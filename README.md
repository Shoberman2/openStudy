# OpenStudy

Anything you want to learn, turned into lessons, a book and slides. Drop in book screenshots, class slides, PDFs or a photo of the whiteboard. OpenStudy sorts it, builds the lessons, and plans your study days until it sticks.

Live at [openstudy-psi.vercel.app](https://openstudy-psi.vercel.app).

- `web/`: the website and the server, in Next.js, with Supabase for accounts and data
- `ios/`: the iPhone app, in SwiftUI
- `shared/`: the spec, sample library and categories that both use. Start with [shared/SPEC.md](shared/SPEC.md).
- [DESIGN.md](DESIGN.md): product and design choices

## Run the website

```bash
cd web
npm ci
npm run dev
```

It opens on http://localhost:3000. Studying works without any keys. Accounts, payments and AI need the environment variables that `web/src/lib/server` reads.

## Check a change

```bash
cd web
npm run lint
npm test
npm run typecheck
npm run build
```

Every pull request runs the same four. The iPhone tests run in Xcode.

## The first version

OpenStudy began as a different product: a Gradio app that screened research papers for bias safeguards, made for the Hugging Face Build Small Hackathon in June 2026. It still runs from its own copy at [build-small-hackathon/openStudy](https://huggingface.co/spaces/build-small-hackathon/openStudy). Its demo video is in `media/`.
