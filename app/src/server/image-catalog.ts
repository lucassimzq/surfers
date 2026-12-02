import type { CatalogModel } from '../shared/types.js';

/**
 * The app's tested list of image models you can install on this Mac.
 *
 * H3-Image: runner and file list from the h3-image-mlx 0.1.0a9 package on PyPI (read Nov 2026,
 * its weights.json and weights-bf16.json): same files, sizes, SHA-256 and pinned URLs. Its README
 * gives about 7 GB peak memory for 4K in stream mode and about 21 GB in resident mode (M5 Pro);
 * memoryGB here is a rounded guide, not measured on an M1 Max.
 *
 * Ships with the app. To add a model, add an entry here with a runner the app can install.
 */
export const CATALOG: CatalogModel[] = [
  {
    "id": "h3-image",
    "kind": "image",
    "name": "MiniMax H3-Image",
    "by": "MiniMax",
    "does": "Text to image, and edits from up to 16 reference images",
    "repos": [
      "MiniMaxAI/MiniMax-H3-Image",
      "Comfy-Org/MiniMax-H3-Image",
      "Comfy-Org/MiniMax-H3"
    ],
    "page": "https://huggingface.co/MiniMaxAI/MiniMax-H3-Image",
    "licence": {
      "name": "MiniMax H3-Image model licence",
      "url": "https://huggingface.co/MiniMaxAI/MiniMax-H3-Image/blob/main/LICENSE",
      "summary": "MiniMax’s own licence, not open source. It limits where and by whom the model may be used, including some regions. Read it before you install."
    },
    "runner": {
      "name": "H3 Image MLX",
      "packages": [
        "h3-image-mlx==0.1.0a9"
      ],
      "python": "3.12",
      "command": "h3-image-mlx",
      "source": "https://github.com/Anionex/h3-image-mlx",
      "args": ["generate", "--models", "{weights}", "--output", "{output}", "--prompt={prompt}", "--width", "{width}", "--height", "{height}", "--seed", "{seed}"],
      "referenceArgs": ["--reference={path}"]
    },
    "maxReferences": 16,
    "variants": [
      {
        "id": "int8",
        "name": "Faster, 8-bit",
        "detail": "The runner’s default. Reads weights as it goes, so memory stays low.",
        "memoryGB": 8,
        "files": [
          {
            "path": "diffusion_models/minimax_h3_image_pruned_int8_convrot.safetensors",
            "bytes": 20979314802,
            "sha256": "83eb140f1ff95c068f8a6886e6d3f3d0d4ab2e07bb2fe6d2ef992a51146ee622",
            "urls": [
              "https://huggingface.co/Comfy-Org/MiniMax-H3-Image/resolve/892de7cb61df49753bf15145a711154803a355cb/diffusion_models/minimax_h3_image_pruned_int8_convrot.safetensors",
              "https://modelscope.cn/models/Comfy-Org/MiniMax-H3-Image/resolve/b8ebf14be96f02e5c58960620a101de71b0bd9f3/diffusion_models/minimax_h3_image_pruned_int8_convrot.safetensors"
            ]
          },
          {
            "path": "text_encoders/qwen3vl_32b_minimax_h3_int8_convrot.safetensors",
            "bytes": 27141342152,
            "sha256": "bc2ced0fbea64757fa9acddccfc0b3f4819d1dcf1da6c124d690d368be283923",
            "urls": [
              "https://huggingface.co/Comfy-Org/MiniMax-H3-Image/resolve/892de7cb61df49753bf15145a711154803a355cb/text_encoders/qwen3vl_32b_minimax_h3_int8_convrot.safetensors",
              "https://modelscope.cn/models/Comfy-Org/MiniMax-H3-Image/resolve/b8ebf14be96f02e5c58960620a101de71b0bd9f3/text_encoders/qwen3vl_32b_minimax_h3_int8_convrot.safetensors"
            ]
          },
          {
            "path": "vae/minimax_h3_image_vae_fp16.safetensors",
            "bytes": 1168505312,
            "sha256": "d80e9c2e5cfc9844869961ff5a58c9a9e52182df6bfb30b26018dd7f348721af",
            "urls": [
              "https://huggingface.co/Comfy-Org/MiniMax-H3-Image/resolve/892de7cb61df49753bf15145a711154803a355cb/vae/minimax_h3_image_vae_fp16.safetensors",
              "https://modelscope.cn/models/Comfy-Org/MiniMax-H3-Image/resolve/b8ebf14be96f02e5c58960620a101de71b0bd9f3/vae/minimax_h3_image_vae_fp16.safetensors"
            ]
          },
          {
            "path": "tokenizer.json",
            "bytes": 7032403,
            "sha256": "a5d85b6dcc535e6b93115a9ef287e6132fdbf30270da6218194ba742261173c7",
            "urls": [
              "https://huggingface.co/MiniMaxAI/MiniMax-H3-Image/resolve/492fd8c4eca666f1085f57e30738c1e0d86b3439/tokenizer/tokenizer.json",
              "https://modelscope.cn/models/MiniMax/MiniMax-H3-Image/resolve/9c8df9ed12b308eb70c32b7cd69a505e03785dff/tokenizer/tokenizer.json"
            ]
          },
          {
            "path": "vae/config.json",
            "bytes": 1826,
            "sha256": "7fcc21bec549804ff0a04d8246e7f90e679d4f8d4b0a27a252bbd18c30e3e4bb",
            "urls": [
              "https://huggingface.co/MiniMaxAI/MiniMax-H3-Image/resolve/492fd8c4eca666f1085f57e30738c1e0d86b3439/vae/config.json",
              "https://modelscope.cn/models/MiniMax/MiniMax-H3-Image/resolve/e5cd4705e4e1f61adea2a1a5cd7f708995e99428/vae/config.json"
            ]
          }
        ],
        "args": [
          "--precision",
          "int8"
        ]
      },
      {
        "id": "bf16",
        "name": "Full quality",
        "detail": "Unquantized weights. About twice the download.",
        "memoryGB": null,
        "files": [
          {
            "path": "diffusion_models/minimax_h3_image_pruned_bf16.safetensors",
            "bytes": 40234657162,
            "sha256": "a767f5325db019588b3491a93d80288d336c826a7aeb87bec67675e554367222",
            "urls": [
              "https://huggingface.co/Comfy-Org/MiniMax-H3-Image/resolve/0bb149f51e3156ed4b90dd45d5620346bfe1df8f/diffusion_models/minimax_h3_image_pruned_bf16.safetensors",
              "https://modelscope.cn/models/Comfy-Org/MiniMax-H3-Image/resolve/b8ebf14be96f02e5c58960620a101de71b0bd9f3/diffusion_models/minimax_h3_image_pruned_bf16.safetensors"
            ]
          },
          {
            "path": "text_encoders/qwen3vl_32b_minimax_h3_bf16.safetensors",
            "bytes": 51506295256,
            "sha256": "600d567f6a9629c8574e8e7041b199bdd9c59a986afa7906910a81919610607d",
            "urls": [
              "https://huggingface.co/Comfy-Org/MiniMax-H3/resolve/54472221d27c695fca9621b0c3ed52f06c4af707/text_encoders/qwen3vl_32b_minimax_h3_bf16.safetensors",
              "https://modelscope.cn/models/Comfy-Org/MiniMax-H3/resolve/0207c9bd588fa1f060aafa9bfe0e98f46056ae5d/text_encoders/qwen3vl_32b_minimax_h3_bf16.safetensors"
            ]
          },
          {
            "path": "vae/minimax_h3_image_vae_fp16.safetensors",
            "bytes": 1168505312,
            "sha256": "d80e9c2e5cfc9844869961ff5a58c9a9e52182df6bfb30b26018dd7f348721af",
            "urls": [
              "https://huggingface.co/Comfy-Org/MiniMax-H3-Image/resolve/892de7cb61df49753bf15145a711154803a355cb/vae/minimax_h3_image_vae_fp16.safetensors",
              "https://modelscope.cn/models/Comfy-Org/MiniMax-H3-Image/resolve/b8ebf14be96f02e5c58960620a101de71b0bd9f3/vae/minimax_h3_image_vae_fp16.safetensors"
            ]
          },
          {
            "path": "tokenizer.json",
            "bytes": 7032403,
            "sha256": "a5d85b6dcc535e6b93115a9ef287e6132fdbf30270da6218194ba742261173c7",
            "urls": [
              "https://huggingface.co/MiniMaxAI/MiniMax-H3-Image/resolve/492fd8c4eca666f1085f57e30738c1e0d86b3439/tokenizer/tokenizer.json",
              "https://modelscope.cn/models/MiniMax/MiniMax-H3-Image/resolve/9c8df9ed12b308eb70c32b7cd69a505e03785dff/tokenizer/tokenizer.json"
            ]
          },
          {
            "path": "vae/config.json",
            "bytes": 1826,
            "sha256": "7fcc21bec549804ff0a04d8246e7f90e679d4f8d4b0a27a252bbd18c30e3e4bb",
            "urls": [
              "https://huggingface.co/MiniMaxAI/MiniMax-H3-Image/resolve/492fd8c4eca666f1085f57e30738c1e0d86b3439/vae/config.json",
              "https://modelscope.cn/models/MiniMax/MiniMax-H3-Image/resolve/e5cd4705e4e1f61adea2a1a5cd7f708995e99428/vae/config.json"
            ]
          }
        ],
        "args": [
          "--precision",
          "bf16"
        ]
      }
    ]
  }
];
