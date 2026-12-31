# The film of delegate-and-verify

This branch holds the short film in the README, so that installing the tool stays small. The tool is on the [main branch](https://github.com/mohamedzhioua/delegate-and-verify).

- `scene.webp`: the film in the README. `scene.mp4`: the same as a video. `scene.jpg`: one frame, for people who turned motion off.
- `source/`: the eight pictures (made with AI, with Codex), `film.html` (camera, light, text) and `shoot.mjs` (takes the frames with Chrome).

The command, the changed line and the result in the film come from [one real job](https://github.com/mohamedzhioua/delegate-and-verify/blob/main/docs/example-astra-run.json). The task text is shortened.

To make it again: `node shoot.mjs 30 0 19 frames`, then

```bash
ffmpeg -framerate 30 -i frames/%04d.jpg -vf "fps=12,scale=960:-1:flags=lanczos" -c:v libwebp_anim -quality 52 -loop 0 scene.webp
```
