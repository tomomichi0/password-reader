# パスワード読み取りツール

プルト共和国（PS版ドラクエ系）のパスワード画面を読み取るための補助ツール。

## 使い方（開発）
```
npm install
npm run dev
```

## GitHub Pagesへのデプロイ
```
npm install
npm run deploy
```
`package.json` の `homepage` をリポジトリ名に合わせて書き換え、
`vite.config.js` の `base` も同じリポジトリ名に合わせてください。

デプロイ後、GitHubリポジトリの Settings > Pages で
Source が `gh-pages` ブランチになっていることを確認してください。
