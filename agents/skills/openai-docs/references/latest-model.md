# Latest model guide

This file is a curated helper. Every recommendation here must be verified against current OpenAI docs before it is repeated to a user.

## Current model map

| Model ID | Use for |
| --- | --- |
| `gpt-6.3-astra` | Flagship for the hardest reasoning, coding and agentic work |
| `gpt-6.2-sol` | Default balance of intelligence and cost; everyday coding |
| `gpt-6.1-terra` | Fast, efficient writing, visual understanding and computer use |
| `gpt-6-luna` | Cost-sensitive, high-volume, focused tasks |
| `gpt-image-2.6-sunburst` | Image generation and edits that need detail or precision |
| `gpt-image-2.6-flare` | Fast image generation and iteration |
| `gpt-live-1.2` | Full-duplex voice with live video input |
| `gpt-realtime-2.1` | Realtime voice with reasoning and tool use |
| `gpt-realtime-2.1-mini` | Smaller realtime voice model |
| `gpt-transcribe` | Speech-to-text |
| `gpt-live-transcribe` | Live speech-to-text |
| `omni-moderation-latest` | Text and image moderation |
| `text-embedding-3-large` | Higher-quality retrieval embeddings; default in this skill because no best-specific row exists |
| `text-embedding-3-small` | Lower-cost embeddings |

## Retired or retiring

| Model ID | API shutdown | Replacement |
| --- | --- | --- |
| `gpt-5-codex`, `gpt-5.1-codex`, `gpt-5.1-codex-max` | 2026-07-23 | `gpt-5.6-sol` |
| `gpt-5.1-codex-mini` | 2026-07-23 | `gpt-5.6-terra` |
| `gpt-image-1.5`, `gpt-image-1-mini` | 2026-12-01 | `gpt-image-2.6-sunburst` or `gpt-image-2.6-flare` |
| `gpt-image-2` | 2027-02-10 | `gpt-image-2.6-sunburst` or `gpt-image-2.6-flare` |
| `gpt-5.1` | 2027-04-01 | `gpt-6.2-sol` |
| `gpt-5.4-nano` | 2027-04-01 | `gpt-6-luna` |

## Maintenance notes

- Model map last checked against the OpenAI models and deprecations pages on 2026-12-22.

- This file will drift unless it is periodically re-verified against current OpenAI docs.
- If this file conflicts with current docs, the docs win.
