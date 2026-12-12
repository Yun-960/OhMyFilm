# Toonflow TrumanMap models

HBAI-Ltd created the original procedural geometry and the model catalog. Copyright 2026 HBAI-Ltd. See [MIT license](LICENSE.toonflow.txt).

OhMyFilm renders the selected Toonflow assets to glTF 2.0 binary files. The pack uses Toonflow's local model definitions and four of its original actor primitives. Its names use the upstream Chinese and English catalog text. [Toonflow TrumanMap source, revision 4c38a98](https://github.com/HBAI-Ltd/Toonflow-app/tree/4c38a988cf15864603b322baa1cf23be2e4f1bad/packages/nodes/trumanMap)

The actor models contain their displayed posture and geometry. The rigged actor includes its skeleton. The source map gives each model's upstream ID, original dimensions, byte size, and SHA-256. [Source map](source-map.json)

The set models include complete interiors and compounds, along with individual pieces from Toonflow's one-click classroom, hospital ward, and historic street recipes. They retain their original model geometry and dimensions. The historic water town and hospital campus come from the upstream whitebox compound and campus collections. [Set recipes](https://github.com/HBAI-Ltd/Toonflow-app/blob/4c38a988cf15864603b322baa1cf23be2e4f1bad/packages/nodes/trumanMap/src/setTemplates.ts), [Whitebox compounds](https://github.com/HBAI-Ltd/Toonflow-app/blob/4c38a988cf15864603b322baa1cf23be2e4f1bad/packages/nodes/trumanMap/src/masterArchitecture/whiteboxCompounds.ts), [Whitebox campuses](https://github.com/HBAI-Ltd/Toonflow-app/blob/4c38a988cf15864603b322baa1cf23be2e4f1bad/packages/nodes/trumanMap/src/masterArchitecture/whiteboxCampus.ts)

To rebuild the pack from that Toonflow checkout, run this command from OhMyFilm with Node.js and its existing dependencies installed.

```sh
node scripts/import-toonflow-previs.mjs ../Toonflow-app-master
node scripts/group-previs-models.mjs
```

The second command creates editable derivatives of the period tea house, inn guestroom, study and academy. It groups original triangles into named object nodes and keeps the original material assignments. The original GLBs remain available under their existing asset IDs. The source map records each derivative's source ID and both file hashes.
