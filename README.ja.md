# OhMyFilm

OhMyFilm は、AI を使った映像制作のためのローカルファーストなデスクトップスタジオです。企画と脚本から絵コンテを作り、テイクを生成・確認し、編集して MP4 に書き出すまでを一つのプロジェクトで行えます。

[English](README.md) · [简体中文](README.zh-CN.md) · [映画ワークスペースのガイド](docs/film-workspace.md)

## 企画から完成映像まで

1. **映画**プロジェクトを作成します。脚本を書くか、チャットで `$ohmyfilm-production` を使い、企画をシーンとショットに分けます。
2. **設定 → プロバイダー**で画像、動画、音声モデルを設定します。キャンバス上で参考素材を整理し、各ショットのテイクを生成または読み込みます。
3. テイクを選び、ショットの順番とトリム範囲を調整します。セリフと音楽の音量を調整し、字幕を追加してプレビューします。
4. 映画パネルから **1080p MP4** に書き出します。書き出したファイルはプロジェクトの素材に入ります。

## ソースから起動

Node.js 22.19 以降と Bun 1.4.5 以降が必要です。

```sh
bun install --frozen-lockfile
bun run dev:desktop
```

Windows では、プロジェクトの依存関係をインストールした後、[OhMyFilm.cmd](OhMyFilm.cmd) からデスクトップアプリをビルドして起動できます。

`bun run package:win` で Windows x64 インストーラーを、`bun run package:win:dir` で展開済みの Windows アプリをビルドできます。プロバイダーの設定、プロジェクトファイル、移行については[映画ワークスペースのガイド](docs/film-workspace.md)を参照してください。

## ライセンスと謝辞

OhMyFilm は [WhiteTowerAI の OhMyGame](https://github.com/WhiteTowerAI/ohmygame) を基にしています。ソースコードは [Apache License 2.0](LICENSE) で配布されます。同梱のサードパーティーコンポーネントには各コンポーネントのライセンスが適用されます。
