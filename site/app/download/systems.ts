export const systems = [
  {
    os: "mac",
    name: "macOS",
    options: [
      ["Apple silicon", "DMG", "mac-arm64-dmg"],
      ["Intel", "DMG", "mac-x64-dmg"],
    ],
  },
  {
    os: "win",
    name: "Windows",
    options: [["x64", "EXE", "win-x64-exe"]],
  },
  {
    os: "linux",
    name: "Linux",
    options: [
      ["x64", "AppImage", "linux-x64-appimage"],
      ["ARM64", "AppImage", "linux-arm64-appimage"],
      ["x64", "DEB", "linux-x64-deb"],
      ["ARM64", "DEB", "linux-arm64-deb"],
    ],
  },
] as const;
