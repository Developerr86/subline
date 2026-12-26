# Subline

Subtitle a video in your browser without uploading it. Subline transcribes the speech, lets you edit the
subtitles over a live preview, and exports an MP4 with them burned in, or just an SRT or VTT file. It can
also remove background noise. All processing runs on your own machine; nothing is uploaded.

## Run it

You need [Node.js](https://nodejs.org) 22.18 or later, and the latest Chrome or Edge.

```sh
git clone https://github.com/Developerr86/subline.git
cd subline
```

Then run the start script:

- **Windows:** double-click `start.bat`
- **macOS or Linux:** run `./start.sh`

It installs anything missing, downloads the speech model into `models/`, and opens Subline in your browser.
The first run downloads about 555 MB of model files plus the packages. After that it starts in seconds and
works offline. If a download is interrupted, run the script again and it continues where it stopped.

Subline opens in your default browser. If that isn't Chrome or Edge, copy the address into one of them.

## How it works

| Step | Tool | Where it runs |
| --- | --- | --- |
| Read audio, decode, encode, write MP4 | [Mediabunny](https://mediabunny.dev) on WebCodecs | Hardware codecs, falling back to software |
| Speech to text | [Parakeet Redux](https://huggingface.co/moondream/parakeet-redux) on ONNX Runtime Web | WebGPU if there is a real GPU, otherwise multi-threaded WASM |
| Noise removal | [DeepFilterNet3](https://github.com/Rikorose/DeepFilterNet) | WASM, split across up to 4 CPU cores |
| Subtitle drawing | Canvas 2D, `src/lib/caption.ts` | One function draws both the preview and the export, so they match |

- `scripts/start.mjs`: setup and local server; `src/lib/models.json` lists the model files it downloads
- `src/main.ts`: interface and editor state
- `src/engine.ts`: starts, feeds and cancels the workers
- `src/workers/`: `stt.ts`, `denoise.ts` and `media.ts`
- `src/lib/cues.ts`: turns timed words into sentence subtitles; SRT and VTT output

Speeds for a 50-second 720p clip on an i7-6700 with a GTX 1660 SUPER: transcription 9 s on GPU or 13 s on
CPU, noise removal 4 s, export 5 s.

## Good to know

- Transcription always uses the original audio, even with noise removal on, because speech recognisers often
  do worse on enhanced audio.
- Cleaned audio is mono. With noise removal off, the original audio track is copied unchanged.
- HDR video is exported as standard dynamic range.
- Audio is held in memory while editing, at about 350 MB per hour of video, or three times that with noise
  removal on.

## Develop

Run the start script once to get the model, then:

```sh
npm run dev
npm test
```

## Credits

Parakeet Redux is by Moondream, derived from NVIDIA's parakeet-tdt-0.6b-v3 (CC BY 4.0). The ONNX conversions
are by [eschmidbauer](https://huggingface.co/eschmidbauer/parakeet-redux-onnx),
[mrfakename](https://huggingface.co/mrfakename/parakeet-redux-ONNX) and
[Olicorne](https://huggingface.co/Olicorne/parakeet-tdt-0.6b-v3-redux-onnx). DeepFilterNet is by Hendrik
Schröter and contributors (MIT or Apache 2.0). Captions are set in Barlow (OFL).

## License

Subline is released under the [MIT License](LICENSE). The speech model and libraries keep their own licenses,
listed above.
