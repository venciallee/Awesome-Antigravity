# Offline Three.js viewer

The stage includes [Three.js r180](https://www.npmjs.com/package/three/v/0.180.0) with GLTFLoader, RoundedBoxGeometry and RoomEnvironment under the accompanying MIT license. It is loaded only for a Three.js render. The Studio bundle stays separate.

To rebuild from the plugin directory, use a temporary directory with npm and Node.js:

```sh
work=$(mktemp -d)
cp scripts/three-stage.entry.mjs "$work/"
npm install --prefix "$work" --ignore-scripts --no-audit --no-fund --save-exact three@0.180.0 esbuild@0.25.11
(cd "$work" && node -e "require('esbuild').buildSync({entryPoints:['three-stage.entry.mjs'],outfile:'stage.min.js',bundle:true,minify:true,legalComments:'inline',target:'chrome110'})")
sed 's/[[:blank:]]*$//' "$work/stage.min.js" > runtime/vendor/three/stage.min.js
cp "$work/node_modules/three/LICENSE" runtime/vendor/three/
```

Verify with the local mesh and radio tests in `runtime/test/cg-integration.test.ts`. Standard installation requires no npm downloads.
