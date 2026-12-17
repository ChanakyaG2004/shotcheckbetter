# ShotCheck product website

An independent static product site. Run `npm run website` from the monorepo root and open http://127.0.0.1:4174. No extra packages or build step are required. Authored HTML, CSS, JavaScript, and optimized photos are in `dist/` and tracked intentionally.

The preview server binds only to localhost. The website links to the public installer release at https://github.com/ChanakyaG2004/ShotCheck-Releases/releases/tag/v0.1.2. That repository distributes binaries only; ShotCheck application source lives in this repository. The website includes installation guidance for the ad-hoc signed preview build. The optional local `/download/ShotCheck-0.1.2-arm64.dmg` endpoint still streams the existing installer from `release/`. Never include the desktop backend, personal photos, database, or model cache in the website deployment.

The interactive product illustration reorders three fixed sample photos. It is explicitly labeled and does not run the desktop model or upload files. Mobile layouts, keyboard focus, native accessible FAQ disclosures, and reduced-motion preferences are supported. Fonts are served by Google Fonts with local fallbacks.

## Photography credits

- Couple: Danik Prihodko, [Pexels source](https://www.pexels.com/photo/bride-with-groom-in-forest-15865411/).
- Rings: Désirée Fawn, [Unsplash source](https://unsplash.com/photos/two-person-showing-silver-colored-rings-0tkmbWNLm9E).
- Celebration: Nikolay Osipenko, [Pexels source](https://www.pexels.com/photo/people-throwing-confetti-on-the-newlyweds-8695488/).

Images were downloaded from the original sources and resized to a maximum dimension of 1,100 pixels. [Pexels license](https://www.pexels.com/license/) and [Unsplash license](https://unsplash.com/license) apply. These are illustrative licensed photos, not user photos or claims about search accuracy.

## Photo editor

The site presents the current ShotCheck source build as a local photo editor with RAW Develop controls, masks, AI removal, described edits with preview/Apply, culling, batch editing and export, profiles, and XMP sidecars. Optional editing models download separately and run locally afterward. Generative replacement is not advertised. The search illustration remains explicitly labelled as a fixed sample.

The editor screenshot comes from the real application using the public PyTorch Hub dog sample: https://github.com/pytorch/hub/blob/master/images/dog.jpg.

The public download remains version 0.1.2, the older search preview. The download section explicitly distinguishes this installer from the photo editor shown on the site.
