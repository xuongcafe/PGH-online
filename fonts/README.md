# Self-hosted fonts

`fonts.css` is generated from the official Google Fonts CSS2 API for these families and app weights: 400, 500, 600, 700, and 800. It uses the API's Latin, Latin-ext, and Vietnamese subsets, declares `font-display: swap`, and points only to files in `/fonts/` so it works from both the application and generated print HTML without a network dependency.

Google Fonts CSS API source URLs:

- Inter: https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap
- Playfair Display: https://fonts.googleapis.com/css2?family=Playfair+Display:wght@400;500;600;700;800&display=swap
- Roboto: https://fonts.googleapis.com/css2?family=Roboto:wght@400;500;600;700;800&display=swap
- Be Vietnam Pro: https://fonts.googleapis.com/css2?family=Be+Vietnam+Pro:wght@400;500;600;700;800&display=swap

Original Google Fonts source and OFL license URLs:

- Inter: https://github.com/google/fonts/tree/main/ofl/inter and https://github.com/google/fonts/blob/main/ofl/inter/OFL.txt — bundled as `inter-OFL.txt`.
- Playfair Display: https://github.com/google/fonts/tree/main/ofl/playfairdisplay and https://github.com/google/fonts/blob/main/ofl/playfairdisplay/OFL.txt — bundled as `playfairdisplay-OFL.txt`.
- Roboto: https://github.com/google/fonts/tree/main/ofl/roboto and https://github.com/google/fonts/blob/main/ofl/roboto/OFL.txt — bundled as `roboto-OFL.txt`.
- Be Vietnam Pro: https://github.com/google/fonts/tree/main/ofl/bevietnampro and https://github.com/google/fonts/blob/main/ofl/bevietnampro/OFL.txt — bundled as `bevietnampro-OFL.txt`.

Font binaries in this directory are WOFF2 files downloaded from the `fonts.gstatic.com` URLs returned by those official CSS2 API responses. The CSS is rewritten to relative-site-root paths (`/fonts/...`) and contains no remote URLs.
