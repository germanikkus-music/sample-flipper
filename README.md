# Sample Flipper

Load a sample, chop it, flip the chops, rearrange them into a new beat, and
export WAVs plus an MPC drum program. Built by Germanikkus for the MPC Live III.

It's plain HTML, CSS and JavaScript with no build step and no internet needed,
so the same folder runs on your Mac offline and on GitHub Pages.

## Run it on your Mac (offline)

Double-click **`index.html`**, or double-click **`Sample Flipper.command`**,
which opens it in your default browser. Chrome or Safari both work.

The first time you open the `.command` file, macOS may ask whether to open it.
If it says it can't be verified, right-click it, choose **Open**, then **Open**
again. After that a double-click works.

## Using it

1. **Load**: drop a file anywhere on the page or tap **Load sample**. WAV, AIFF,
   MP3, M4A and the audio track of an MP4 are supported. WAV/AIFF keep their
   sample rate; everything else decodes at 44.1 kHz.
2. **Sample BPM** (the sample's own tempo): read from the file name when it
   has one (Splice-style names like `OS_ES_90_synth_chords_love_Am.wav` → 90
   BPM), otherwise detected from the audio. **Detect**, **½**, **×2** and
   **Tap** adjust it, or set **Sample is** to the number of bars the sample is
   (1, 2, 4, 8 or 16) and the BPM comes from its length. The info line under
   the waveform shows how many bars that makes it.
3. **Trim** (optional, before chopping): turn on **Select** (or hold
   <kbd>Shift</kbd>) and drag across the waveform. The edges snap to beats
   while **Snap to beat** is on, and the info line shows the length in bars.
   Drag the yellow edges to adjust; **▶ Sample** plays just the selection.
   **Keep** trims the sample to the selection, **Cut** removes it and joins
   the rest. Either one re-chops the result. **Undo** (<kbd>⌘Z</kbd>) puts it
   back; <kbd>Esc</kbd> or a click clears the selection.
4. **Chop**:
   - **Transients** with a **Sensitivity** slider (good for drums). If it
     finds fewer than 4 hits, the status line says so: switch to Equal slices.
   - **Equal slices**: 4, 8, 16 or 32 (good for chords and pads; sustained
     loops are sliced one chop per bar automatically).
   - **Tap chop** (or <kbd>M</kbd>): plays the sample; tap on each hit to drop
     a marker.
   - **+ Marker**: when on, clicking the waveform adds a chop there.
     **Double-click** the waveform adds one in any mode. (+ Marker and
     Select take turns: turning one on turns the other off.)
   - **Clear chops** removes every marker, so the whole sample is one chop
     on A01. Press **Chop** to chop again.
   - Drag markers to adjust. Right-click a marker, or select it and press
     <kbd>Delete</kbd>, to remove it.
   - Scroll or pinch to zoom, drag to pan, click the overview strip to jump.
5. **Pads**: 16 pads laid out like the MPC (A01 bottom-left). Click or tap, or
   play a MIDI controller (see **Play it in live**), or
   use the keys: <kbd>1 2 3 4</kbd> / <kbd>Q W E R</kbd> / <kbd>A S D F</kbd> /
   <kbd>Z X C V</kbd> (top row to bottom row). Up to 64 chops across banks A–D.
6. **Flip** the selected chop: reverse, pitch (±24 semitones, changes speed
   like an MPC tune), gain, fade in/out, and choke (choked chops cut each other
   off). **Apply to all** copies the settings to every chop.
7. **Sequencer**: all bars in one chart, 4 bars by default. **Length**
   switches to 2 or 1 bar, which makes the cells bigger. <kbd>Space</kbd>
   plays and stops. **Original** puts each chop where it sat in the loop
   (shorter loops repeat to fill the bars), **Swing** shuffles the 16ths.
   **Flip it** rearranges pads A01–A16 (the bank on screen) in the style
   picked next to it:
   - **Random**: a chop on most 8ths, the odd 16th, each bar on a downbeat.
   - **Shuffle**: the original rhythm with the chops swapped around.
   - **Chop & stab**: hits on the beats with gaps between.
   - **Stutter**: a chop per beat, some rolled as 16ths or 8ths (more often
     at the end of a bar).
   - **Half-time**: the original groove at half speed.
   - **Reverse order**: the original rhythm, chops back to front.
   - **Call & response**: bars 1 and 3 play the original, bars 2 and 4 a flip.

   **Sound** decides how much a flip also changes single steps. **As is** only
   moves chops around. **Some changes** and **Lots of changes** add a reversed
   chop that swells into bar 1, a pitched hit for a turnaround near the end,
   rolls, hits cut short to leave space, and quieter hits off the beat.

   Each Flip it is kept: **◀ ▶** step through the last 20, and edits you make
   to a flip stay with it. Chopping again starts a fresh list.
   **Edit steps**: turn it on and click a step (or <kbd>Shift</kbd>-click or
   right-click one any time) to set its own **Reverse**, **Pitch**,
   **Volume**, **Roll** and **Length**. They add to what the pad already does
   and change only that step. A roll spreads its hits over the step's Length.
   Reversed with a short Length plays the front of the chop backwards, so it
   swells into the next hit. In the grid ◀ means reversed, ▲ ▼ pitch, a
   number is a roll, a part-filled cell is cut short, and darker is quieter.

   **Play it in live**: press **● Rec** (or <kbd>T</kbd>). From a stop you get
   a one-bar count-in, then the pattern and drums start and every pad you play
   lands on the nearest step, on top of what's there. While it's playing, Rec
   punches in and out. A take is a new entry in the ◀ ▶ list, so ◀ goes back
   to how it was. **MIDI** (above the pads, needs Chrome) connects a
   controller: pads (channel 10, note 36 up, or a Launchpad) play the pads,
   and keys play the selected pad at other pitches with middle C as recorded.
   After a reload, click the page once: Chrome keeps it silent until then.
   **Launchpad** picks which of its pads play here:
   - **All 4 blocks** (the default): every block plays the same 16
     chops, always the bank on screen. The left side plays them as they are.
     The right side plays them pitched, up at the top and down at the bottom,
     by **Right ±** semitones (an octave to start with; pitched-up chops
     are shorter, pitched-down ones longer). Recording keeps the pitch.
     With MPC Desktop open, the MPC hears the blocks as its own banks: A
     bottom left, B top left, C bottom right, D top right. Sounds its track has
     there play along with the chop, so put drums on A to layer them and leave
     B, C and D empty to hear just the chops. The Guide's last page has a map.
   - **Left blocks only**: leaves the right side to the MPC.
   - **Bottom left only**: leaves the top left to the MPC too.
   - **64 different chops**: the four blocks are banks A (bottom left), B (top
     left), C (bottom right) and D (top right).
   - **User page (ch 16)**: the User page is for Sample Flipper, and
     Drums and Keys are left to MPC Desktop. Set the User page up once in
     Novation Components (components.novationmusic.com):
     make a custom mode for the Launchpad Mini MK3 with four **Drum Grids**
     covering the 8×8, laid out and numbered like the Drums page (bottom left
     starts at note 36, top left 52, bottom right 68, top right 84), set every
     grid to **MIDI channel 16**, and send it to the Launchpad's
     User slot. The app switches to this setting by itself when it hears channel 16.
     In the MPC, turn off **Global** for the Launchpad (Preferences → MIDI /
     Sync → Input Ports), leave **Track** on, and set the track's MIDI Input
     Port to the Launchpad and its channel to 1.

   **● Record audio** (above the pads, or <kbd>Y</kbd>) saves what you play as
   a `.wav` with your own timing, instead of steps. Press **■ Save audio** to
   stop; the file goes to your Downloads. The practice beat and
   count-in clicks aren't in it. With the pattern, drums or Follow MPC running,
   the file starts exactly on a bar line and has the Tempo in its name, so it
   drops onto a bar of an MPC audio track. Otherwise it starts on your first
   hit. Takes stop and save by themselves after 5 minutes. Needs Chrome.

   **Load drums** (above the pads) puts your own drums on the pads, so a hit
   plays the chop and the drum: on screen, on the computer keys, on an MPK's
   pads and on the Launchpad's bottom-left block. The Launchpad's other blocks
   play the chops alone. Pick one loop
   and it's cut into 8 pads (or 4 or 16); pick several files and each gets a
   pad, in name order, up to 16. A loop you sliced in the MPC keeps those cuts:
   load its `.wav` from the project's `_[ProjectData]` folder. Drums play at
   their own speed, like in the MPC, and are not warped to the Tempo.
   - **● Rec** writes them to the **Drums** row under the grid. A cell shows the
     pad number (+ = more than one). Click it to clear the step; click an empty
     one to add the drum pad you hit last. **Flip it** leaves the drums alone.
   - Exports keep them apart so you can balance them on the MPC. **Record
     audio** and **Pattern .wav** give a zip with two WAVs that line up.
     **Chops .zip** gets a second folder with the drums as their own kit and
     pattern.
   - **Drums on** turns them on or off, in exports too. Do that when the MPC plays the same
     drums, or you hear them twice.
   - They are saved with the project and stay loaded for the next sample.

   How hard you hit sets the step's volume unless **Full level** is on. On an
   MPK mini Plus the Play and Record buttons work too.
8. **Beat**: a drum beat to play your chops against (the same drums as
   Chord Stage).
   - **▶ Beat** (or <kbd>B</kbd>) starts and stops it. **Beat style**: neo
     soul, boom bap, R&B slow jam, trap, pop, funk, gospel shuffle, jazz
     swing, bossa nova, click, and three in 3/4 (slow 3/4, jazz waltz, click
     3/4). **Drums** sets the level, **Fills every 4 bars** adds a fill at the
     end of every 4th bar and a crash on the next bar 1.
   - **Tempo** is what the beat *and the pattern* play at; **Tap** sets it
     (tap 4 times). Until you set it yourself, Tempo follows Sample BPM, so
     nothing is warped. **Tempo = sample** puts it back on the sample's tempo.
     Tempo, style, level and warp are remembered.
   - **Drums with ▶ Play** (on by default): ▶ Play starts the drums too, both
     on bar 1, and ■ Stop stops both. With the beat already running, ▶ Play
     waits for its next bar 1 (the button shows **… bar 1**), and the beat
     keeps going when you stop the pattern. ▶ Beat with a pattern playing
     comes in on the pattern's next bar 1.
   - One clock runs the drums and the pattern, so they can't drift. Changing
     the Tempo or the style while they play stays in time.
   - **Warp**: how the chops fit a Tempo that isn't the sample's own. The
     line under the beat says what's happening (for example "Sample 90 BPM →
     plays at 84, stretched 7% slower, same pitch").
     - **Keep pitch (stretch)**: each chop is time-stretched so it fills the
       same number of steps at the new tempo, pitch unchanged. Each chop
       still starts on its step, so hits land on the beat. Best within about
       ±15%; further than that you'll hear some graininess on sustained
       sounds (a sharp hit is left as is and just cut or padded).
     - **Repitch (MPC-style)**: chops play faster or slower like a record
       or the MPC's tune, so the pitch moves with the tempo (+1.2 semitones
       for 90 → 84 BPM). Cleanest sound, but the key changes.
     - **Off**: chops play as recorded; each still starts on its step, so
       the hits are on the beat, but at a faster Tempo long chops get cut
       off by the next one and at a slower Tempo there are gaps.
   - **Swing** in the sequencer is separate from the beat's swing. Swung
     styles (neo soul, gospel, jazz) push their off-beats late; raise
     **Swing** if the chops sound early against them.
   - The pattern is always in 4/4 steps. Over a 3/4 style it keeps the beat
     but its bars won't line up with the drum bars, so use a 3/4 style for
     3/4 samples played by hand on the pads.
   - **Follow MPC**: the pattern starts, stops and takes its tempo from MPC
     Desktop, using the MPC's MIDI clock. Set it up once:
     1. In **Audio MIDI Setup** on the Mac: **Window → Show MIDI Studio**,
        double-click **IAC Driver**, tick **Device is online**.
     2. In the MPC's **Preferences → MIDI / Sync**: **Sync Output** = MIDI
        Clock, and under **Output Ports** turn on **Sync** for the IAC Driver.
     3. Tick **Follow MPC** here.

     Then press Play on the MPC. Press **● Rec** first to record from its bar
     1. Pressing ▶ Play here while the MPC runs joins at its next bar. Untick
     **Drums with ▶ Play** if the MPC has the drums. The first hit can come
     about 20 ms late, because a clock can't announce its start ahead of
     time; everything after it is on the grid. If the chops sit late or early
     all the way through, change **Nudge** (below 0 = earlier). Needs Chrome.
9. **Export**:
   - **Chops .zip**: one WAV per chop with flips baked in, plus an MPC drum
     program (`.xpm`) in the same folder. Unzip, copy the folder to your MPC
     (SD card, USB or the internal drive), and load the `.xpm`. Chop 1 is on
     pad A01; choked chops share mute group 1.
   - The zip also holds the sequence as an MPC pattern (`.mpcpattern`),
     with the number of bars set by **Bars**. On the MPC, load the program onto a
     track, then import the pattern into that track. Chop 1 plays note 36
     (pad A01), chop 2 note 37, and so on, with swing baked in.
   - Steps with their own pitch, reverse or length are rendered as extra WAVs
     on pads from the next free bank up (B01 for 16 chops or fewer), and the
     pattern plays those pads. Volume becomes velocity and rolls become
     separate notes. Lengths are cut for the Tempo at export. The program has
     128 pads; if a pattern needs more, the rest play their plain chop and the
     status line says so.
   - **Pattern .wav**: the sequence rendered at the Tempo (warped the way
     Warp is set) for 1, 2 or 4 bars, cut to exact loop length. The drums
     aren't in it.
   - **Export chop .wav**: just the selected chop. Chops (here and in the
     zip) export as recorded, not warped, so the MPC can warp them itself.
   - 16-bit or 24-bit.

10. **Projects**: your sample, chops, flips, takes, pattern and settings save
    by themselves in the browser, and the last session reopens when you load
    the page. **Projects** (top right) names a session to keep it, saves a
    copy, reopens or deletes. Projects you name stay; of the rest, the last 5
    are kept. **Save to file** makes a `.sfproj` backup you can open with
    **Load sample**, also on another computer. Saves belong to one browser and
    one address, so the offline copy and the GitHub Pages copy each have their
    own list, and clearing the browser's site data deletes them. Trim Undo
    isn't saved.

## Put it on GitHub Pages

1. Create a new repository on GitHub (for example `sample-flipper`). It can be
   public, or private if your GitHub plan allows Pages on private repos.
2. From this folder:

   ```bash
   git remote add origin https://github.com/YOUR-USERNAME/sample-flipper.git
   git push -u origin main
   ```

3. On GitHub: **Settings → Pages → Build and deployment → Source: Deploy from
   a branch**, branch **main**, folder **/ (root)**, then **Save**.
4. After a minute it's live at `https://YOUR-USERNAME.github.io/sample-flipper/`.
   It works on your phone too. Audio never leaves the device; everything runs
   in the browser.

## Releasing a change

Raise the version in `index.html`: the number next to Germanikkus and every
`?v=`. Browsers keep the old scripts for up to 10 minutes otherwise.

## Notes and limits

- The `.xpm` follows the layout of Akai's own drum kits (file version 2.1, the
  XML format MPC OS 2.x and 3.x both load). It has been checked against those
  kits but not yet loaded on an MPC, so try it once on the Live III before
  relying on it.
- The `.mpcpattern` uses the older JSON layout found in Akai's drum-kit
  patterns and in the NeoSoul expansion (960 ticks per beat). MPC OS 3.x saves
  a newer layout but ships expansions in the older one. It also hasn't been
  imported on the MPC yet.
- Pitch is baked into exported chops by resampling, so a pitched-up chop is
  shorter and a pitched-down chop longer, same as the MPC's tune.
- BPM detection is tuned for loops. For a one-shot or a long song, check the
  number and use ½ / ×2 / Tap.
- The step grid shows the 16 pads of the current bank. With more than 16
  chops, switch banks to place the others.
- An MP4 with no audio track, or with audio the browser can't decode (for
  example ALAC), shows an error. Convert those to WAV first.

## Files

```
index.html            the app
css/style.css         look and feel
js/audio.js           decoding, flips, time-stretch, WAV encoding, downloads
js/analysis.js        transient and BPM detection
js/beat.js            drum beat styles and synth drums (from Chord Stage)
js/steps.js           what a step can change, and Flip it's sound changes
js/midi.js            MIDI controller input
js/sync.js            follows the MPC's MIDI clock
js/store.js           saved projects and .sfproj files
js/take.js            records what you play as audio
js/drums.js           your own drum sounds on the pads
js/waveform.js        waveform, zoom, markers
js/xpm.js             MPC drum program writer
js/zip.js             tiny ZIP writer (no libraries)
js/app.js             UI, pads, sequencer + beat clock, warp, exports
Sample Flipper.command  double-click launcher for macOS
docs/guide.html       color-coded guide (the Guide link in the app)
docs/Sample Flipper Guide.pdf  the same guide as a 4-page PDF
```

To rebuild the PDF after editing `docs/guide.html`, open the guide in Chrome and
print it (Save as PDF, Letter, no margins, background graphics on), or:

```bash
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --no-pdf-header-footer --virtual-time-budget=3000 --print-to-pdf="docs/Sample Flipper Guide.pdf" "file://$PWD/docs/guide.html"
```
