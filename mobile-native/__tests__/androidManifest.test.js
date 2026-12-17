const { readFileSync } = require("fs");
const { join } = require("path");

const read = (path) => readFileSync(join(__dirname, "..", path), "utf8");

// Google Maps closes the whole app when the live map opens and this entry is missing.
test("every Android build carries a Maps key entry, so opening Live map cannot close the app", () => {
  const manifest = read("android/app/src/main/AndroidManifest.xml");
  expect(manifest).toMatch(/android:name="com\.google\.android\.geo\.API_KEY"\s+android:value="\$\{mapsApiKey\}"/);
  expect(read("android/app/build.gradle")).toMatch(/manifestPlaceholders = \[mapsApiKey: viviMapsApiKey \?: "[^"]+"\]/);
});
