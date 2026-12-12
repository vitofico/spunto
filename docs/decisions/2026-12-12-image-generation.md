# Prompt-only image previews

The requested image tool follows the preview and insert flow used in Accapo. This revises the original exclusion of image generation in the product requirements. It leaves the writing assistant, automatic labelling and vision routes separate.

1. An editor opens **Generate image**. A signed-in session or paired device loads available image models for the current space. The space owner can save a default. No provider call generates an image during discovery or startup.
2. The editor reviews the model and destination and submits a description of up to 4,000 characters. The request has no note ID or attachment references. Private editors and viewers do not offer generation. Anyone who types or pastes sensitive text into the prompt is choosing to send it.
3. The server checks the live catalog again and pins the route revision for Svincolo. A changed route requires a fresh selection. The existing provider queue, timeouts and hosted allowance apply. Spunto sends one request and does not download remote result URLs or retry a paid call automatically.
4. The preview stays in memory. Discarding it does not create an attachment. Only **Insert image** adds the result and the optional alt text and caption. Android can keep an inserted image locally for later upload. A generation request is never queued for offline replay.

The API uses `GET /api/v1/ai/images` for the available models and default, `PUT` to select the default and `POST` to generate one preview. A successful response to `POST` is a non-cacheable raster image. The setting is scoped to the existing space store. No new database migration or image repository is required.
