# CONTEXT

Glossary of canonical terms for Read2Me — a personal, local-first read-aloud tool
(Chrome extension frontend, local TTS backend). Terms only; no implementation details.

## Terms

### Continuous Reading
The core interaction and end goal of the product: the user presses play once on a page
and the tool reads the readable content from a starting Block onward, auto-advancing from
one Block to the next, controllable via a mini-player (pause, skip, speed). The user
may start from any Block (e.g. by clicking it), not only from the top of the page.
Reading happens in place on the live page, not in a separate reader view.

### Main Content Container
The region of a page that holds the actual content worth reading (the article body),
as opposed to navigation, sidebars, banners, comments, and footers. Only Blocks inside
the Main Content Container are eligible for Continuous Reading.

### Block
A unit of readable content (typically a paragraph, heading, or list item) that is
synthesized and read as one piece. Continuous Reading is a queue of Blocks.

### Engine
The TTS model (and its runtime) that turns a Block's text into audio. Engines are
interchangeable behind the server's synthesis interface; the extension never knows
which Engine is active. Launch Engine: Kokoro-82M, English only.

### Block Source
Anything that can produce an ordered list of Blocks from a document. The live web page
is the only Block Source at launch; a PDF viewer is a planned future Block Source. The
player and queue consume Blocks without knowing which Block Source produced them.

### Mini-player
The floating on-page widget that controls Continuous Reading: play/pause, skip back
10 seconds, skip forward 10 seconds, voice, speed, close. Skipping is time-based, not
Block-based; jumping to a specific Block is done by clicking the Block itself.

### Two-tier Highlight
The target highlight behavior (post-MVP): the sentence currently being read carries a
light wash while the word currently being spoken carries a stronger chip, both moving
in sync with the audio. The MVP ships a single-tier highlight on the current Block.

### Selection Reading
A secondary interaction: the user selects arbitrary text and triggers read-aloud on
exactly that selection. Simpler than Continuous Reading because the user, not the tool,
decides what is readable.
