#!/usr/bin/env bash
# Rebuilds the tiny video fixtures used by the metadata-stripping tests (src/server/video-metadata.test.ts and the Rust
# catalog tests). Needs GStreamer (gst-launch-1.0 with the vpx, jpeg, isomp4, subparse and matroska plugins); the committed
# files are what CI uses, so this only runs by hand. Each file is 2 s of 64x48 test pattern at 15 fps with known, identifying
# tags; the QuickTime ones also carry a mono PCM audio track and a subtitle track whose only sample is "SECRET-TRACK-TEXT".
# After a rebuild, update stripped.sha256.json (sha256 of each cleaned file; the TS and Rust tests both check it).
set -euo pipefail
cd "$(dirname "$0")"
# gst-launch re-joins its argv before parsing, so the values carry no spaces or quotes.
TAGS='title=SecretTitle,artist=JaneDoe,geo-location-latitude=48.8584,geo-location-longitude=2.2945,geo-location-elevation=35.0,datetime=(datetime)2024-05-01T10:20:30Z,device-manufacturer=AppleSecret,device-model=iPhoneSecret,encoder=SecretEncoder,comment=PrivateComment'
VIDEO="videotestsrc num-buffers=30 ! video/x-raw,width=64,height=48,framerate=15/1"
SRT=$(mktemp --suffix=.srt)
trap 'rm -f "$SRT"' EXIT
printf '1\n00:00:00,000 --> 00:00:01,500\nSECRET-TRACK-TEXT\n' > "$SRT"

qt() { # $1 = output, $2 = extra qtmux properties
  gst-launch-1.0 -q qtmux name=m $2 ! filesink location="$1" \
    $VIDEO ! jpegenc quality=15 ! taginject "tags=$TAGS" ! m.video_0 \
    audiotestsrc num-buffers=8 samplesperbuffer=1000 ! audioconvert ! audio/x-raw,format=U8,channels=1,rate=4000 ! m.audio_0 \
    filesrc location="$SRT" ! subparse ! m.subtitle_0
}
webm() { # VP8 + Vorbis: vorbisenc writes the tags into its comment header too (CodecPrivate).
  gst-launch-1.0 -q webmmux name=m ! filesink location=meta.webm \
    $VIDEO ! vp8enc deadline=1 ! taginject "tags=$TAGS" ! m. \
    audiotestsrc num-buffers=20 ! audioconvert ! taginject "tags=$TAGS" ! vorbisenc quality=0.1 ! m.
}
mkv() { # Matroska VP8 + FLAC: flacenc writes the tags as a VORBIS_COMMENT block in the A_FLAC CodecPrivate.
  gst-launch-1.0 -q matroskamux name=m ! filesink location=flac.mkv \
    $VIDEO ! vp8enc deadline=1 ! m. \
    audiotestsrc num-buffers=10 samplesperbuffer=800 ! audioconvert ! audio/x-raw,rate=8000,channels=1 ! taginject "tags=$TAGS" ! flacenc ! m.
}
[[ ${1:-} == --webm-only ]] || {
  qt meta.mov ""                         # moov after mdat (needs the faststart move)
  qt faststart.mov "faststart=true"      # moov already first
  qt frag.mov "fragment-duration=500"    # fragmented (moof/mdat pairs)
  node augment.mjs meta.mov --moov
  node augment.mjs faststart.mov --moov
  node augment.mjs frag.mov
}
webm
mkv
ls -la
