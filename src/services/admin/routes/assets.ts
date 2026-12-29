import path from 'node:path';
import { Router } from 'express';
import { ADMIN_STYLES } from '../adminStyles';

/** 認証前の画面でも使う、CSS・JavaScript・フォント。 */
export function createAssetsRouter(): Router {
  const router = Router();
  router.get('/tabler-icons.css', (_req, res) => {
    res
      .type('text/css')
      .sendFile(path.resolve(require.resolve('@tabler/icons-webfont/dist/tabler-icons.min.css')));
  });
  // 3.53 以降の tabler-icons.min.css は、分類ごとに分割した woff2 を参照する。
  const tablerFontsDirectory = path.join(
    path.dirname(require.resolve('@tabler/icons-webfont/dist/tabler-icons.min.css')),
    'fonts'
  );
  router.get('/fonts/:file', (req, res, next) => {
    const file = String(req.params.file);
    if (!/^tabler-icons(?:\.[a-z0-9-]+)?\.woff2$/.test(file)) {
      next();
      return;
    }
    res.type('font/woff2').sendFile(file, { root: tablerFontsDirectory }, (error) => {
      if (error && !res.headersSent) next();
    });
  });
  router.get('/admin.css', (_req, res) => {
    res.type('text/css').send(ADMIN_STYLES);
  });
  // ビルドでは tsc が .js をコピーしないため、npm run build が dist の同じ場所へ置く。
  router.get('/admin.js', (_req, res) => {
    res.type('text/javascript').sendFile('admin.js', { root: path.join(__dirname, '../assets') });
  });
  return router;
}
