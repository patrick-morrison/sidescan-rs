# sidescan-rs

[Open the viewer](https://patrick-morrison.github.io/sidescan-rs/) and drop in a Lowrance SL2 recording. The waterfall and map follow the same ping. Right-click either view to mark a contact, copy coordinates or start a measurement.

![Corrected sidescan and survey mosaic at Guildford](docs/survey.png)

Adjust the bottom pick, gain and track filters. Export a GeoTIFF, pings as CSV or contacts as GeoJSON. Choose **Screenshot** and drag a box on either view to make a scaled PNG.

![Cropping a waterfall figure with a 5 m scale bar](docs/figure.png)

The desktop app uses Rust and Tauri. GeoJSON projects keep the track, coverage, contacts and settings. Keep the original SL2 alongside the project.

Supports combined port/starboard channel 5. Positions assume a flat bed. Recordings stay local. Online basemaps request tiles for the area in view.
