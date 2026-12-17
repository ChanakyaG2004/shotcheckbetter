# ShotCheck 0.1.2 — macOS preview

Local photo search for Apple Silicon Macs running macOS 14 or later. Download the DMG below, open it, and drag ShotCheck to Applications. Node.js, Python, and Terminal are not required to use the packaged app.

This early release includes local indexing, semantic search, cached thumbnails, incremental indexing, and native Finder reveal. The model is bundled for offline processing. Photos remain on your computer.

## Changes in 0.1.2

**New**

- HEIC/HEIF photos (iPhone and many recent cameras) are indexed, previewed, and searchable.
- Settings page: choose the processing device (Automatic, Apple GPU, or CPU) and photos per batch. Changes apply without restarting or reindexing.
- Rename a library from its Library settings.
- Dark appearance that follows macOS.
- Step through photos in the preview with the arrow keys or the new previous/next buttons.
- Search results show Strong, Possible, or Weak match labels instead of raw scores, and say when no strong match was found.
- Files that could not be indexed are listed in the app, each with a plain-language reason.

**Improved**

- Moving or renaming photos inside a library no longer re-processes them.
- Faster repeated searches and filename search on large libraries.
- The gallery loads more photos automatically while scrolling.
- The index button reads "Index photos" until a library has been indexed.

**Fixed**

- Large previews of RAW photos failed to open.
- Reindexing could fail when a RAW photo's thumbnail had to be rebuilt.

## Compatibility and limits

- Apple Silicon only; Windows and Intel Mac installers are not available.
- Tested on an M1 Pro. Older supported macOS versions have not been tested on separate hardware.
- Common RAW extensions are recognized through LibRaw/rawpy. Real camera RAW compatibility has not yet been broadly validated.
- This is a preview release, not a photo editor. Original files remain in place.

## Installation note

The app is ad-hoc signed and has not been notarized by Apple. macOS may block its first launch. After attempting to open it, go to System Settings → Privacy & Security and use Open Anyway for ShotCheck if you trust this download. Do not disable Gatekeeper globally.

## Verify the download

SHA-256 for `ShotCheck-0.1.2-arm64.dmg`:

`f255230185514ac450cafd154c3c0c9cd2587f4b1747b8b76446ba932150de0d`

Website: https://shotcheck-photo-search.gidipally-chanakya.chatgpt.site

This repository distributes installers only. Application source is maintained in a separate repository.
