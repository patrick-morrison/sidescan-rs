# sidescan-rs

[Open the viewer](https://patrick-morrison.github.io/sidescan-rs/) and drop in Lowrance SL2 or SL3 files or a survey folder. **Tracks** shows or hides each pass. Click a name to inspect its waterfall. Scroll the waterfall or timeline to move through a recording.

Press **/** to find a contact, waypoint or track, or paste decimal coordinates in latitude, longitude order. Press **Enter** to jump to the result.

![Corrected sidescan and survey mosaic at Guildford](docs/survey.png)

Right-click either view to mark a contact, copy coordinates or measure. Import and export GPX waypoints, tracks and routes. Select a contact in either view or in **Contacts**. Use the arrows to step through passes or **Sheet** to export them together at one scale. **North up** uses the heading at each contact. Beam arrows point away from the boat. **Layers → Waypoints** toggles markers in both views.

**Sidescan to QGIS** · Choose **Export → Export to QGIS**. Open the single `.qgz` file for a colourised mosaic, survey tracks, labelled contacts, GPX lines and a toggleable bottom-pick layer. No plugin required.

Separate exports include GeoTIFF, ping CSV and contact GeoJSON.

Choose **Screenshot** and drag a box on either view to make a scaled PNG.

![Cropping a waterfall figure with a 5 m scale bar](docs/figure.png)

**Save project** keeps tracks, coverage, contacts and settings in one GeoJSON. Keep the original recordings. Open them with the project in the browser or [download the desktop app](https://github.com/patrick-morrison/sidescan-rs/releases/latest) for macOS, Windows or Linux.

Supports combined port/starboard channel 5. **3D** shows individual bottom picks or an interpolated surface with optional sidescan imagery. The surface uses smoothed depth picks and skips triangle edges over 140 m. Positions assume a flat bed. Recordings stay local. Online basemaps request tiles for the area in view.
