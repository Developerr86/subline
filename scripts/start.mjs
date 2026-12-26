// Sets up whatever is missing (packages, speech model), then builds and opens Subline.
// Uses only Node built-ins until the packages are installed.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const modelsDir = join(root, 'models')
process.chdir(root)

function fail(message) {
  console.error(`\n${message}`)
  process.exit(1)
}

function checkNode() {
  const [major, minor] = process.versions.node.split('.').map(Number)
  if (major < 22 || (major === 22 && minor < 18)) {
    fail(`Subline needs Node.js 22.18 or later, and this is ${process.versions.node}. Get it from https://nodejs.org`)
  }
}

function installPackages() {
  // Reinstall only when the lockfile has changed since the last successful install.
  const stamp = join(root, 'node_modules', '.subline-installed')
  const wanted = createHash('sha256').update(readFileSync('package-lock.json')).digest('hex')
  if (existsSync(stamp) && readFileSync(stamp, 'utf8') === wanted) return console.log('Packages: ready')
  console.log('Packages: installing')
  const { status } = spawnSync('npm ci --no-audit --no-fund', { stdio: 'inherit', shell: true })
  if (status !== 0) fail('Installing packages failed. Check your connection and run this again.')
  writeFileSync(stamp, wanted)
}

const sizeOf = (path) => (existsSync(path) ? statSync(path).size : 0)

async function sha256(path) {
  const hash = createHash('sha256')
  await pipeline(createReadStream(path), hash)
  return hash.digest('hex')
}

/** Downloads to a .part file, so an interrupted run resumes and never leaves a broken model behind. */
async function download({ name, url, bytes, sha256: expected }) {
  const target = join(modelsDir, name)
  const part = `${target}.part`
  if (sizeOf(part) > bytes) rmSync(part)
  let done = sizeOf(part)

  if (done < bytes) {
    const response = await fetch(url, { headers: done ? { Range: `bytes=${done}-` } : {} })
    if (!response.ok || !response.body) throw new Error(`the server answered ${response.status}`)
    const resuming = response.status === 206
    if (!resuming) done = 0
    let shown = -1
    const show = () => {
      const percent = Math.floor((done / bytes) * 100)
      if (percent === shown) return
      shown = percent
      if (process.stdout.isTTY) process.stdout.write(`\r  ${name}  ${percent}% of ${(bytes / 1e6).toFixed(1)} MB `)
    }
    await pipeline(
      Readable.fromWeb(response.body),
      async function* (chunks) {
        for await (const chunk of chunks) {
          done += chunk.length
          show()
          yield chunk
        }
      },
      createWriteStream(part, { flags: resuming ? 'a' : 'w' }),
    )
    if (process.stdout.isTTY) process.stdout.write('\n')
    else console.log(`  ${name}  done`)
  }

  if ((await sha256(part)) !== expected) {
    rmSync(part)
    throw new Error('the file arrived damaged')
  }
  renameSync(part, target)
}

async function fetchModels() {
  const files = JSON.parse(readFileSync('src/lib/models.json', 'utf8'))
  const missing = files.filter((f) => sizeOf(join(modelsDir, f.name)) !== f.bytes)
  if (!missing.length) return console.log('Speech model: ready')
  const total = missing.reduce((sum, f) => sum + f.bytes, 0)
  console.log(`Speech model: downloading ${Math.ceil(total / 1e6)} MB into the models folder (first run only)`)
  mkdirSync(modelsDir, { recursive: true })
  for (const file of missing) {
    for (let attempt = 1; ; attempt++) {
      try {
        await download(file)
        break
      } catch (error) {
        if (attempt === 3) fail(`Could not download ${file.name}: ${error.message}. Run this again to pick up where it stopped.`)
        console.log(`\n  ${file.name}: ${error.message}. Retrying.`)
      }
    }
  }
}

async function serve() {
  const { build, preview } = await import('vite')
  await build({ logLevel: 'warn' })
  const server = await preview({ preview: { port: 5199, open: !process.argv.includes('--no-open') } })
  console.log(`\nSubline is running at ${server.resolvedUrls.local[0]}`)
  console.log('Use Chrome or Edge. Keep this window open, and press Ctrl+C to stop.')
}

checkNode()
installPackages()
await fetchModels()
if (!process.argv.includes('--setup-only')) await serve()
