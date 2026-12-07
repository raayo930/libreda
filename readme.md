# Libreda V1

XR V1 プロキシエンジンを搭載した、高速・高互換の Web プロキシブラウザです。

## 主な機能

### XR V1 プロキシエンジン
- **単一エンジン構成 (`/xr1-service/`)**: Ultraviolet V3 をベースに互換性パッチを適用し、動画サイト・SNS・WebGL / WebSocket ゲームなど幅広いサイトに対応。
- **通信の高速化**: HTTP/2 上流接続（Undici）、バイナリ多重化 WebSocket（`/xr1-mux`）、サーバー側 RAM キャッシュ、HTML サブリソース先読み、DNS キャッシュ、Service Worker 二層キャッシュ（RAM + CacheStorage）、リンクホバー先読みを搭載。
- **YouTube 再生支援**: サーバー側での PO トークン発行（`/xr1/yt-pot`）およびモバイル環境向け再生フォールバックに対応。
- **Bare / Wisp 中継**: Bare Server（v2 / v3）および Wisp WebSocket 中継を内蔵し、ダウンロード向けのサーバー側ストリーミングフォールバックにも対応。

### ブラウザ UI
- **タブ & ワークスペース管理**: タブのドラッグ並び替え、閉じたタブの復元 (`Ctrl+Shift+T`)、非アクティブタブの自動スリープ、ワークスペース切替、Chrome 風タブグループに対応。
- **ブラウジング支援**: ページ内検索 (`Ctrl+F`)、多言語ページ翻訳 (`/api/translate`)、ズーム・フルスクリーン、UI の一時非表示。
- **サイト別設定**: 開いているサイト単位で広告ブロック ON/OFF、PC / スマホ表示切替、カスタム CSS / JS 適用、Cookie 削除が可能。
- **統合 DevTools**: プロキシ内ページの Console ログ・ネットワーク記録・Elements DOM 検査をまとめた開発者パネルを内蔵。

### 広告ブロック
- Service Worker レベルでの広告リクエスト遮断と、HTML 読み込み時の非表示 CSS 注入に対応。
- サイト別の許可リスト（除外設定）をサポート。

### プライバシー・カスタマイズ
- **テーマ**: ダーク / ホワイト / システム同期 / カスタム配色（プリセット・カラーピッカー対応）。
- **タブ偽装**: プリセット（Google / Gmail / Google Classroom / Google ドライブ / Wikipedia）または任意のタイトル・ファビコン URL でタブ表示を変更可能。
- **パニックボタン & about:blank**: 任意のキーで指定 URL へ即座に遷移するパニックボタンと、`about:blank` タブ内での自動起動に対応。
- **検索エンジン & ショートカット**: DuckDuckGo / Google / Bing の切替、ホーム画面および新規タブのカスタムショートカット管理。

### アカウント & Cookie 管理
- **サーバー側認証**: `scrypt` + ソルトによるパスワードハッシュと HttpOnly セッション Cookie を使用（永続セッション対応）。
- **データ同期**: ログイン中はブックマーク・履歴・背景画像・検索エンジン設定・Cookie 保存ポリシーをアカウント単位で保存・同期（ゲスト時はローカル保存）。
- **Cookie ポリシー**: 既定およびサイト別に「保存する / 保存しない（セッション終了時に削除）」を設定可能。

### PWA 対応
- アプリシェル用 Service Worker（`pwa-sw.js`）と Web App Manifest により、ホーム画面への追加およびスタンドアロン起動に対応。

## 動作要件

- Node.js `>= 16.0.0`（Dockerfile では `node:20-alpine` を使用）
- npm `>= 7.0.0`

## セットアップ・起動方法

```bash
npm install
npm start
```

起動後、デフォルトでは `http://localhost:3300` でアクセスできます。

### 環境変数

| 変数名 | 既定値 | 説明 |
| --- | --- | --- |
| `PORT` | `3300` | サーバーのリッスンポート |
| `NODE_ENV` | - | `production` を指定するとセッション Cookie に `Secure` 属性を付与 |
| `COOKIE_SECURE` | - | `1` を指定するとセッション Cookie に `Secure` 属性を明示的に付与 |

### Docker での起動

```bash
docker build -t libreda-v1 .
docker run -p 8080:8080 libreda-v1
```

### Render へのデプロイ

同梱の `render.yaml`（Render Blueprint）を使用してそのままデプロイできます。

## ディレクトリ構成

```text
.
├── index.js            # Express サーバー、Bare / Wisp / /xr1-mux、翻訳・キャッシュ・API
├── auth.js             # サーバー側認証（登録・ログイン・セッション管理）
├── yt-pot.js           # YouTube PO トークン発行モジュール
├── static/
│   ├── index.html      # ホーム画面・埋め込みブラウザオーバーレイ
│   ├── pwa-sw.js       # PWA アプリシェル用 Service Worker
│   ├── worksheets/     # ブラウザ UI (go.html / go.js)、設定・更新履歴、広告ブロック、DevTools
│   └── xr1/            # XR V1 プロキシ設定・Service Worker・トランスポート・YouTube 補助
├── Dockerfile
└── render.yaml
```

## 更新履歴

### v1.0.0
- **Libreda V1 初回リリース**
- **XR V1 プロキシエンジン**: Ultraviolet V3 ベース構成、HTTP/2 上流接続、バイナリ多重化 WebSocket (`/xr1-mux`)、RAM / SW キャッシュ、YouTube PO トークン発行・再生フォールバックを搭載
- **ブラウザ UI**: ワークスペース、Chrome 風タブグループ、タブ復元・自動スリープ、ページ内検索、多言語ページ翻訳、カスタム CSS / JS、統合 DevTools を実装
- **広告ブロック & プライバシー**: Service Worker 広告遮断、サイト別 Cookie ポリシー、タブ偽装、パニックボタン、`about:blank` 起動に対応
- **アカウント同期 & PWA**: サーバー側認証によるデータ同期およびホーム画面追加 (PWA) に対応

## ライセンス

GPL-3.0-or-later
