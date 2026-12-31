# Third-party notices

Code and artwork from other projects that ships inside the app.

The Surfers faces (`app/src/ui/avatars`, the phone's asset catalog and the app icon) are the owner's own artwork.

## Pacifico

`app/src/ui/fonts/pacifico-latin.woff2` draws the word "Surfers" on the welcome screen. Copyright 2018 The Pacifico Project Authors (https://github.com/googlefonts/Pacifico). Licensed under the SIL Open Font License, Version 1.1 (https://openfontlicense.org): it may be used, bundled and shipped with any software, but not sold on its own.

## uqr

`app/src/ui/setup.tsx` draws the QR code that adds your iPhone with uqr (https://github.com/unjs/uqr), bundled into the Mac app. Copyright (c) Project Nayuki and (c) 2023 Anthony Fu. Licensed under the MIT License (https://opensource.org/license/mit): it may be used, copied, changed and shipped, as long as the copyright and licence notice stay with it.

## PDF.js

`app/src/ui/pdf-view.tsx` draws PDFs in the Mac and Windows app with PDF.js (https://github.com/mozilla/pdf.js, the `pdfjs-dist` package), bundled into the app. Copyright Mozilla Foundation and the PDF.js contributors. Licensed under the Apache License, Version 2.0 (https://www.apache.org/licenses/LICENSE-2.0): it may be used, changed and shipped, as long as the licence and this notice stay with it.

## whisper.cpp and Whisper

`app/src-tauri/talk` gets names right with whisper.cpp (https://github.com/ggml-org/whisper.cpp), whose library ships inside the Mac app. Copyright (c) 2023-2026 The ggml authors. The model it reads is OpenAI's Whisper large-v3-turbo (https://github.com/openai/whisper), copyright (c) 2022 OpenAI, in the ggml authors' format; it isn't in the app and is downloaded only when you ask for it. Both are licensed under the MIT License (https://opensource.org/license/mit): they may be used, copied, changed and shipped, as long as the copyright and licence notice stay with them.
