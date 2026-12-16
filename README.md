# SpeakingOS

SpeakingOS is an AI speaking coach MVP focused on one reliable IELTS Speaking learning loop:

```text
Practice → Speech-to-Text → Transcript Confirm → Assessment → Memory → Review
```

## Workspace

This repository is organized as an npm monorepo:

```text
apps/
  web/      # Next.js 15 desktop web app
  desktop/  # Rust/Tauri desktop client (Windows + macOS): push-to-talk voice answers
  api/      # NestJS REST + OpenAPI API
  worker/   # BullMQ background workers
packages/
  shared/   # shared zod schemas, enums, DTO types
  prompts/  # versioned prompt templates + output schemas
infra/
  compose/  # local PostgreSQL / Redis / MinIO
plans/
  speakingos-mvp-v1-design.md
```

## Quick start

```bash
npm install
cp .env.example .env
npm run dev:infra
npm run prisma:generate
npm run dev
```

## Useful commands

```bash
npm run dev              # run web, api, and worker concurrently
npm run build            # build all workspaces
npm run typecheck        # typecheck all workspaces
npm run prisma:generate  # generate Prisma client for the API app
npm run dev:infra        # start local postgres/redis/minio
npm run stop:infra       # stop local infra
```

## Speech-to-text providers

The worker's `stt` queue is provider-agnostic, mirroring the LLM layer. Set
`SPEECH_PROVIDER` to a spec — `vendor[:model]`:

| Spec | Needs | Notes |
| --- | --- | --- |
| `fake` (default) | — | canned transcript for UI-only dev |
| `openai:<model>` | `OPENAI_API_KEY` | bare `openai` + `OPENAI_TRANSCRIPTION_MODEL` also works |
| `groq:<model>` | `GROQ_API_KEY` | Whisper on Groq |
| `gemini:<model>` | `GEMINI_API_KEY` | audio sent inline (WAV/MP3 safest) |
| `deepseek:asr` | `DEEPSEEK_API_KEY` | refuses recordings over 120 s before uploading |
| `whisper-local[:model]` | local server | loopback-only (127.0.0.1/::1); audio never leaves the machine |
| `openai-compatible:<model>` | `SPEECH_BASE_URL` | any compatible server (vLLM, LiteLLM, …); key optional |

`SPEECH_LANGUAGE` (default `en`, `auto` to detect) is normalized per vendor.
Every transcript passes through noise-tag cleanup (`[BLANK_AUDIO]`,
`(coughing)`, …); a recording with no speech fails the session with a
re-record message instead of reaching assessment. The web recorder runs the
same energy VAD used for that check — live level meter, speech-detected
hint, and near-silent recordings are never uploaded.

```bash
npm run speech:probe -w @speakingos/worker -- groq:whisper-large-v3-turbo  # config/connectivity, sends no audio
```

The STT adapters, energy VAD, and utterance guards are adapted from
[open-skydive](https://github.com/Chrischen996/open-skydive) (MIT, Open
Skydive contributors) — see the headers in `apps/worker/src/tools/speech/`
and `packages/shared/src/audio/`.

## Authentication

The API uses bearer JWTs (`JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET` in
`.env`; placeholder values are refused in production). Register or log in
via `POST /auth/register` / `POST /auth/login` (token rotation at
`POST /auth/refresh`); the practice, memory, review, and dashboard
endpoints require the access token. The web app keeps it in a cookie and
redirects to `/login` when missing; the desktop client takes it in
Settings. Local seed demo account: `demo@speakingos.local` /
`demo-password` (development only).

## Desktop client (Windows + macOS)

`apps/desktop` is a Rust/Tauri app for Windows and macOS (following
open-skydive's Windows-client stack): a global Ctrl+Space hotkey plus
push-to-talk recording (cpal mic, energy VAD guarding silence) uploads
today's answer to the API on release, and the transcript/assessment
comes back in the window. It hides to the tray and keeps listening.
Develop with `cargo test` / `cargo run` in `apps/desktop/src-tauri`;
the GitHub Actions `desktop` workflow builds the Windows NSIS installer
and an Apple Silicon DMG on every relevant push. Details in
[`apps/desktop/README.md`](apps/desktop/README.md).

## Design document

The unified product and architecture design lives at [`plans/speakingos-mvp-v1-design.md`](plans/speakingos-mvp-v1-design.md).
