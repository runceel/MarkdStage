# Markdown の記述

> English version: [English](../markdown-authoring.md)

MarkdStage では、Markdown をそのまま正本として扱います。デッキの実体は、必要に応じて
フロントマターと `---` の区切りを足しただけの、ふつうの Markdown ファイルです。

## スライドを区切る

空行を挟んで、`---` だけの行を書きます。

```markdown
## First slide

- First point

---

## Second slide

- Second point
```

フェンス付きコードブロックの中の区切りはコードとして扱われ、新しいスライドにはなりません。

## スライドではなく A4 ドキュメントを書く

スライドではなく読みやすい A4 縦のドキュメントにしたいファイルは、先頭のフロントマターに
`format: document` を追加します。

```markdown
---
format: document
title: Design review
---

# Design review

Introduction.

---

この本文は新しいスライドではなく、水平線の後に続きます。
```

ドキュメントモードでは通常の Markdown の規則に従い、`---` は水平線または Setext 見出しの下線になり、
スライドを区切りません。モードを決めるのは先頭のフロントマターだけです。`layout`、`size`、
`background-image`、ページフッター、自動の裏表紙、段階表示ディレクティブなどスライド専用の設定は
適用されません。テーマ、コード、表、画像、Mermaid、Architecture DSL、Archify、Adaptive Cards は
共通のレンダラーで描画されます。Architecture 図は 16:9 のキャンバスのままページ幅に縮小されます。
幅の広い表はセルの文字と余白を縮小してページ幅に収めます。列数が多い表は読みにくくなる場合があるため、
書き出した PDF でも確認してください。

プレビューは A4 幅で連続してスクロールする 1 枚のページです。印刷時の改ページ位置は表示されません。
改ページについては [PDF を書き出す](presenting-and-export.md#pdf-を書き出す) を参照してください。
`format: document` のないファイルはこれまでどおりスライドデッキです。

## フロントマターでデッキを設定する

ファイル先頭のフロントマターに、デッキ全体の設定を書きます。

```markdown
---
title: Quarterly review
deck: Quarterly review
theme: microsoft
layout: title
---

# Quarterly review
```

スライドごとにフロントマターを書くこともできます。スライド側の値がデッキ側の値より優先されます。

| キー | 意味 |
| --- | --- |
| `title` | ブラウザーやドキュメントのタイトル |
| `format` | A4 ドキュメントにする場合は `document`。スライドでは省略（先頭のフロントマターのみ） |
| `deck` | フッターに出すデッキ名 |
| `kicker` | 見出しの上に添える小さなラベル |
| `page` / `total` | 明示したいページ情報 |
| `layout` | `title`、`section`、`center`、`backcover` |
| `size` | `auto`、`compact`、`normal`、`large`、`xlarge` |
| `theme` | `dark`、`light`、`microsoft`、`custom` |
| `theme-file` | ワークスペースからの相対パスで指定するカスタムテーマ CSS |
| `background-image` | `/assets/background.png` などの個別背景。全テーマ・レイアウトで最優先、後続には継承しない |
| `logo` / `copyright` | 裏表紙に載せる情報 |

ページ情報を省くと MarkdStage が自動で補います。タイトル、セクション、裏表紙には
ページ番号を出しません。画面のページカウンターは裏表紙も数えますが、
自動生成されるスライドフッターの総ページ数には裏表紙を含めません。

先頭のスラッシュを省いた `assets/background.png` 形式も使えます。
背景画像は Markdown と同じ階層の `assets/`、ワークスペース直下の `assets/` の順に
探します（ソース名がない場合は直下のみ）。拡張子は `.svg`、`.png`、`.webp`、
`.jpg`、`.jpeg` のみ、最大 2 MiB です。リモート URL と `data:` URL は禁止です。
画像は中央配置で全体を覆い、既存背景を下地にして本文の背面に表示されます。
未指定のときだけフォールバックし、不正な値や不存在はエラーになります。
共通背景・レイアウト別背景の優先順位は[テーマとレイアウト](themes-and-layouts.md)を参照してください。

## レイアウトを使い分ける

- 最初のスライドは `layout: title` にします。
- 上寄せの標準スライドでは `layout` を書きません。
- 短い見出しだけの章区切りには `layout: section` を指定します。
- 内容が少なく、上下中央に置きたいときだけ `layout: center` を指定します。
- 裏表紙がまだない場合は、Canvas Extension が自動で足します。

例は[テーマとレイアウト](themes-and-layouts.md)を参照してください。

## コンテンツサイズを調整する

既定は `size: auto` です。余白の多い標準スライドは大きく表示しますが、
コード、表、画像、図があるスライドは自動で拡大しません。

サイズを固定したいときは `compact`、`normal`、`large`、`xlarge` を指定します。

```markdown
---
size: large
---

## One important message
```

読み込んだ Markdown では、スライド先頭に `<!-- slide-size: large -->` と書く方法も使えます。

## 標準 Markdown を使う

MarkdStage は次の記法に対応しています。

- 見出し、段落、リスト、引用、強調、リンク
- 表とインラインコード
- フェンス付きコードブロック
- 画像
- Mermaid 図
- Architecture DSL 図
- 絵文字
- GitHub のアラート（`> [!NOTE]`、`[!TIP]`、`[!IMPORTANT]`、`[!WARNING]`、`[!CAUTION]`）

アラートを使うと、引用ブロックがテーマの info、success、accent、warning、danger の色で
表示されます。トップレベルの引用ブロックの 1 行目に、マーカーだけを書きます。

```markdown
> [!WARNING]
> リリース前に署名キーをローテーションしてください。
```

未対応のマーカー、マーカーと同じ行に続く文字、入れ子の引用は、GitHub と同じく
通常の引用ブロックとして表示されます。

## 図の記法を使い分ける

図の関係から自動的にレイアウトしたいときは Mermaid を使います。
図に安定した位置やサイズ、グループ、アイコン、コネクターの経路が必要で、
スライドのテーマとの整列を意図的に保ちたいときは Architecture DSL を使います。

どちらも同じテーマ付きデッキのパイプラインで描画されます。
Architecture DSL は、図の構成が重要な場合に、画面上での編集、配置の安定、
PowerPoint でのネイティブな扱いやすさを加えます。
これは、Markdown を正本にしたまま、作成から発表、レイアウト確認、出力まで
同じデッキを扱えるという MarkdStage のワークフローの一部です。

フェンス付きコードに言語名を書くと、シンタックスハイライトが効きます。

````markdown
```csharp
var deck = new Presentation("slides.md");
```
````

## スピーカーノートを追加する

スライドに直接（コードフェンスの外に）HTML コメントを書きます。1枚に複数書けます。

```markdown
## Deployment

- Deploy after validation.

<!--
Explain the rollback plan before showing the command.
-->
```

ノートの中でも Markdown を使えます。ノートは Canvas の発表者ビュー、Desktop のメインウィンドウ、
CLI の発表者ビューに出るほか、PowerPoint エクスポートでは各スライドのノート欄にプレーンテキストとして
書き出されます。通常のスライド、投影用ウィンドウ、PDF には出ません。

コードフェンスの中のコメントと `slide-size` ディレクティブは、ノートとして扱いません。

## ローカル画像を追加する

Markdown ファイルと同じ場所か、ワークスペースルートに `assets/` フォルダーを作ります。

```markdown
![Diagram showing the deployment flow](/assets/deployment.png)
```

Markdown と同じ場所の `assets/` を先に探すため、デッキ固有の画像でワークスペース共通の画像を
差し替えられます。画像には必ず意味のある代替テキストを付けてください。

[次へ: テーマとレイアウト →](themes-and-layouts.md)
