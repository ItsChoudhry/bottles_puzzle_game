import fs from 'node:fs';
import path from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const LEVELS_SRC_DIR = path.resolve(__dirname, '../data/levels');
const INDEX_FILES = new Set([
  'journey.json',
  'daily.json',
  'campaign-original.json',
  'campaign.json',
  'coverage.json',
]);

interface CoverageManifest {
  inScope: Record<string, unknown>;
}

function readInScopeIds(): Set<string> {
  const coveragePath = path.join(LEVELS_SRC_DIR, 'coverage.json');
  if (!fs.existsSync(coveragePath)) {
    return new Set();
  }
  const raw = fs.readFileSync(coveragePath, 'utf8');
  const parsed = JSON.parse(raw) as CoverageManifest;
  return new Set(Object.keys(parsed.inScope ?? {}));
}

function isTestBuild(mode: string, outDir: string): boolean {
  return (
    Boolean(process.env.VITEST) ||
    mode === 'test' ||
    outDir.includes('dummy-non-existing-folder')
  );
}

function bottlesLevelsPlugin(): Plugin {
  let outDir = path.resolve(__dirname, 'dist');
  let skipBundle = false;

  return {
    name: 'bottles-levels-plugin',
    configResolved(config) {
      skipBundle = isTestBuild(config.mode, config.build.outDir);
      if (skipBundle) {
        return;
      }
      outDir = path.resolve(__dirname, config.build.outDir);
    },
    configureServer(server) {
      const inScopeIds = readInScopeIds();

      server.middlewares.use('/data/levels', (req, res, next) => {
        if (!req.url || req.method !== 'GET') {
          next();
          return;
        }
        const cleanUrl = decodeURIComponent(req.url.split('?')[0] ?? '');
        const rel = cleanUrl.replace(/^\/+/, '');

        if (INDEX_FILES.has(rel)) {
          const fullPath = path.join(LEVELS_SRC_DIR, rel);
          if (fs.existsSync(fullPath)) {
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(fs.readFileSync(fullPath));
            return;
          }
        }

        if (rel.startsWith('by-id/') && rel.endsWith('.json')) {
          const id = rel.slice('by-id/'.length, -'.json'.length);
          if (!inScopeIds.has(id)) {
            res.statusCode = 404;
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(JSON.stringify({ error: 'Level not in Release 1 scope', id }));
            return;
          }
          const fullPath = path.join(LEVELS_SRC_DIR, 'by-id', `${id}.json`);
          if (fs.existsSync(fullPath)) {
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(fs.readFileSync(fullPath));
            return;
          }
        }

        res.statusCode = 404;
        res.end('Not Found');
      });
    },
    closeBundle() {
      if (
        skipBundle ||
        Boolean(process.env.VITEST) ||
        outDir.includes('dummy-non-existing-folder')
      ) {
        return;
      }
      const coveragePath = path.join(LEVELS_SRC_DIR, 'coverage.json');
      if (!fs.existsSync(coveragePath)) {
        return;
      }

      const inScopeIds = readInScopeIds();
      const targetLevelsDir = path.join(outDir, 'data', 'levels');
      const targetByIdDir = path.join(targetLevelsDir, 'by-id');
      fs.mkdirSync(targetByIdDir, { recursive: true });

      for (const fileName of INDEX_FILES) {
        const src = path.join(LEVELS_SRC_DIR, fileName);
        if (fs.existsSync(src)) {
          fs.copyFileSync(src, path.join(targetLevelsDir, fileName));
        }
      }

      for (const id of inScopeIds) {
        const src = path.join(LEVELS_SRC_DIR, 'by-id', `${id}.json`);
        if (!fs.existsSync(src)) {
          throw new Error(`Missing in-scope level file: ${src}`);
        }
        fs.copyFileSync(src, path.join(targetByIdDir, `${id}.json`));
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), bottlesLevelsPlugin()],
  server: {
    fs: {
      allow: [path.resolve(__dirname), path.resolve(__dirname, '../data/levels')],
    },
  },
  worker: {
    format: 'es',
  },
  build: {
    target: 'es2022',
  },
});
