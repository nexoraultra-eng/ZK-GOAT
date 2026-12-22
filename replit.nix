# ZK Bot v2.1 — Replit system packages (by ZK Zihad)
# Node 20 + the native libraries the `canvas` npm package needs
# (music cover cards, avatar frames, rank cards) + build tools so
# node-gyp can compile canvas/sqlite3/bcrypt from source if a prebuilt
# binary does not match Replit's environment.
{ pkgs }: {
  deps = [
    pkgs.nodejs_20
    pkgs.ffmpeg # autolink/video mux (Dockerfile parity)
    pkgs.yt-dlp # video/audio downloads

    # canvas runtime + build dependencies
    pkgs.cairo
    pkgs.pango
    pkgs.libjpeg
    pkgs.giflib
    pkgs.librsvg
    pkgs.pixman
    pkgs.pkg-config

    # node-gyp build toolchain (canvas / sqlite3 / bcrypt source fallback)
    pkgs.python3
    pkgs.gcc
    pkgs.gnumake

    # misc native-module helpers
    pkgs.libuuid
  ];

  env = {
    # Let prebuilt canvas binaries find the Nix-provided shared libraries.
    LD_LIBRARY_PATH = pkgs.lib.makeLibraryPath [
      pkgs.cairo
      pkgs.pango
      pkgs.libjpeg
      pkgs.giflib
      pkgs.librsvg
      pkgs.pixman
      pkgs.libuuid
    ];
    # Let node-gyp find cairo/pango/etc. when building canvas from source.
    PKG_CONFIG_PATH = pkgs.lib.makeSearchPath "lib/pkgconfig" [
      pkgs.cairo.dev
      pkgs.pango.dev
      pkgs.libjpeg.dev
      pkgs.giflib
      pkgs.librsvg.dev
      pkgs.pixman.dev
    ];
  };
}
