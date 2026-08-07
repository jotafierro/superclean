#!/usr/bin/env node
import * as fs from 'fs';
import * as path from 'path';
import { execSync, execFileSync } from 'child_process';
import * as readline from 'readline/promises';

// Rutas clave en macOS (el símbolo ~ se expande a la carpeta home del usuario)
const HOME = process.env.HOME || '';

export const TARGETS = {
  userCaches: path.join(HOME, 'Library/Caches'),
  userLogs: path.join(HOME, 'Library/Logs'),
  trash: path.join(HOME, '.Trash'),
  downloads: path.join(HOME, 'Downloads'),
  xcodeDerivedData: path.join(HOME, 'Library/Developer/Xcode/DerivedData'),
  // Safari corre sandboxed: su cache real vive fuera de ~/Library/Caches, en su Container
  safariCache: path.join(HOME, 'Library/Containers/com.apple.Safari/Data/Library/Caches'),
};

export type Config = {
  userCaches: boolean;
  userLogs: boolean;
  trash: boolean;
  downloads: boolean;
  xcodeDerivedData: boolean;
  safariCache: boolean;
  npmCache: boolean;
  yarnCache: boolean;
  homebrewCache: boolean;
  dockerCleanup: boolean;
  dockerPruneAll: boolean;
  downloadsMaxAgeDays: number;
};

export const DEFAULT_CONFIG: Config = {
  userCaches: true,
  userLogs: true,
  trash: true,
  downloads: true,
  xcodeDerivedData: true,
  safariCache: true,
  npmCache: true,
  yarnCache: true,
  homebrewCache: true,
  dockerCleanup: true,
  // -a borra imágenes no-dangling, --volumes puede borrar datos de BD: opt-in, no por defecto
  dockerPruneAll: false,
  downloadsMaxAgeDays: 30,
};

export function mergeConfig(raw: Partial<Config> = {}): Config {
  const merged: Config = { ...DEFAULT_CONFIG, ...raw };
  // Un ~/.superclean.json escrito a mano puede traer cualquier tipo, y dos casos son destructivos:
  // downloadsMaxAgeDays 0/-1/null hace que TODO ~/Downloads cuente como viejo, y el string
  // "false" es truthy, así que quien intenta desactivar dockerPruneAll terminaría activándolo.
  for (const key of Object.keys(DEFAULT_CONFIG) as (keyof Config)[]) {
    if (typeof DEFAULT_CONFIG[key] === 'boolean') (merged as any)[key] = merged[key] === true;
  }
  const days = Number(merged.downloadsMaxAgeDays);
  merged.downloadsMaxAgeDays =
    Number.isFinite(days) && days >= 1 ? days : DEFAULT_CONFIG.downloadsMaxAgeDays;
  return merged;
}

export function loadConfig(configPath: string): Config {
  if (!fs.existsSync(configPath)) return DEFAULT_CONFIG;
  try {
    const raw = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
    return mergeConfig(raw);
  } catch (error: any) {
    console.warn(`⚠️ No se pudo leer ${configPath}, usando configuración por defecto: ${error.message}`);
    return DEFAULT_CONFIG;
  }
}

const BIG_FILE_MIN_MB = 100;
const BIG_FILE_LIMIT = 30;

export function getFlagNumber(argv: string[], flag: string, fallback: number): number {
  const idx = argv.indexOf(flag);
  const value = idx !== -1 ? Number(argv[idx + 1]) : NaN;
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

export function resolveBigFilesArgs(
  argv: string[],
  home: string
): { scanDir: string; minSizeMB: number; limit: number } | null {
  const flagIndex = argv.indexOf('--big-files');
  if (flagIndex === -1) return null;

  const nextArg = argv[flagIndex + 1];
  const scanDir = nextArg && !nextArg.startsWith('--') ? nextArg : home;
  return {
    scanDir,
    minSizeMB: getFlagNumber(argv, '--min-size', BIG_FILE_MIN_MB),
    limit: getFlagNumber(argv, '--limit', BIG_FILE_LIMIT),
  };
}

/**
 * Solo lista, no borra: la decisión de qué archivo grande ya no se necesita es del usuario.
 */
export function findLargeFiles(scanDir: string, minSizeMB: number, limit: number): void {
  if (!fs.existsSync(scanDir)) {
    console.warn(`⚠️ No existe el directorio ${scanDir}`);
    process.exitCode = 1;
    return;
  }
  // find sale con 1 ante `-size +1.5M`, y `+0M` haría match con todos los archivos
  const sizeMB = Math.max(1, Math.floor(minSizeMB));
  console.log(`🔍 Buscando archivos de más de ${sizeMB}MB en ${scanDir}...\n`);

  // Sin shell: scanDir es un elemento de argv, así que `$(...)`, backticks y comillas son inertes.
  // -prune no desciende a node_modules/.git (7x más rápido que descartarlos con -not -path).
  const args = [
    scanDir,
    '(', '-name', 'node_modules', '-o', '-name', '.git', ')', '-prune',
    '-o', '-type', 'f', '-size', `+${sizeMB}M`, '-print0',
  ];

  let out: string;
  try {
    out = execFileSync('/usr/bin/find', args, {
      maxBuffer: 1024 * 1024 * 100,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).toString();
  } catch (error: any) {
    // find sale con 1 por cada carpeta que no pudo leer, pero ya imprimió lo que sí encontró:
    // sin stdout es un fallo real (ruta inválida), con stdout es un resultado parcial válido.
    if (error.stdout == null || error.stdout.length === 0) {
      const detail = error.stderr ? error.stderr.toString().trim() : '';
      console.warn(`⚠️ Error buscando archivos grandes: ${detail || error.message}`);
      process.exitCode = 1;
      return;
    }
    out = error.stdout.toString();
  }

  // -print0 + split('\0'): un nombre de archivo con \n o | no rompe el parseo
  const rows: { size: number; file: string }[] = [];
  for (const file of out.split('\0')) {
    if (!file) continue;
    try {
      rows.push({ size: fs.statSync(file).size, file });
    } catch {
      // desapareció mientras escaneábamos
    }
  }
  if (rows.length === 0) {
    console.log('No se encontraron archivos por encima del umbral.');
    return;
  }
  rows.sort((a, b) => b.size - a.size);
  for (const { size, file } of rows.slice(0, limit)) {
    console.log(`  ${(size / (1024 * 1024)).toFixed(1).padStart(8)} MB  ${file}`);
  }
  console.log('\nRevisa la lista y borra manualmente lo que ya no necesites (este modo no borra nada).');
}

// macOS bloquea acceso a ciertas carpetas (Caches/CloudKit, .Trash) sin Full Disk Access para la terminal
// ENOTEMPTY entra aquí porque rmSync recursivo se come el EPERM del hijo y reporta
// ENOTEMPTY en el ancestro: sin esto el hint no aparece justo en el caso Caches/CloudKit.
function permissionHint(error: any): string {
  return error.code === 'EPERM' || error.code === 'EACCES' || error.code === 'ENOTEMPTY'
    ? ' (macOS requiere Acceso Total al Disco: System Settings → Privacy & Security → Full Disk Access, agrega tu terminal)'
    : '';
}

/**
 * Elimina de forma recursiva el contenido de un directorio sin borrar el directorio raíz.
 */
export function cleanDirectoryContent(dirPath: string, dryRun: boolean): void {
  // lstat, no existsSync: existsSync/readdirSync siguen symlinks, así que un target simlinkeado
  // (p.ej. ~/Library/Caches movido a otro disco) hacía que se borrara el contenido del destino
  // dejando el link intacto y reportando "Limpiado con éxito".
  let stats: fs.Stats;
  try {
    stats = fs.lstatSync(dirPath);
  } catch {
    return; // no existe: no-op
  }
  if (!stats.isDirectory()) {
    console.warn(`⚠️ ${dirPath} no es un directorio real (¿symlink?), se omite.`);
    return;
  }

  try {
    const files = fs.readdirSync(dirPath);
    let failures = 0;
    for (const file of files) {
      const curPath = path.join(dirPath, file);
      if (dryRun) {
        console.log(`  [dry-run] borraría: ${curPath}`);
        continue;
      }
      try {
        fs.rmSync(curPath, { recursive: true, force: true });
      } catch (error: any) {
        failures++;
        console.warn(`⚠️ No se pudo borrar ${curPath}: ${error.message}${permissionHint(error)}`);
      }
    }
    if (dryRun) return; // ya se listó entrada por entrada; no hay nada "limpiado con éxito"
    console.log(
      failures > 0
        ? `✅ Limpiado con éxito: ${dirPath} (${failures} elemento(s) sin permiso para borrar)`
        : `✅ Limpiado con éxito: ${dirPath}`
    );
  } catch (error: any) {
    console.warn(`⚠️ No se pudo leer ${dirPath}: ${error.message}${permissionHint(error)}`);
  }
}

/**
 * Limpia la carpeta de descargas basándose en la última fecha de modificación.
 */
export function cleanOldDownloads(downloadsPath: string, maxAgeDays: number, dryRun: boolean): void {
  if (!fs.existsSync(downloadsPath)) return;

  const now = Date.now();
  const maxAgeMs = maxAgeDays * 24 * 60 * 60 * 1000;
  let deletedCount = 0;

  try {
    const files = fs.readdirSync(downloadsPath);
    for (const file of files) {
      const filePath = path.join(downloadsPath, file);
      try {
        // lstat: un symlink debe juzgarse por su propia edad, no por la del destino.
        // ctime además de mtime: wget/curl -R/unzip/cp -p ponen el mtime del servidor, así que un
        // tarball de 2021 descargado hoy se borraría el mismo día. ctime no se puede fijar hacia
        // atrás (birthtime sí: APFS lo arrastra con utimes), así que es el que marca "llegó recién".
        const stats = fs.lstatSync(filePath);
        if (now - Math.max(stats.mtimeMs, stats.ctimeMs) > maxAgeMs) {
          if (dryRun) {
            console.log(`  [dry-run] borraría: ${filePath}`);
          } else {
            fs.rmSync(filePath, { recursive: true, force: true });
          }
          deletedCount++;
        }
      } catch (error: any) {
        console.warn(`⚠️ No se pudo procesar ${filePath}: ${error.message}${permissionHint(error)}`);
      }
    }
    console.log(
      dryRun
        ? `🧹 Descargas: se borrarían ${deletedCount} archivos/carpetas con más de ${maxAgeDays} días de antigüedad.`
        : `🧹 Descargas: Se eliminaron ${deletedCount} archivos/carpetas con más de ${maxAgeDays} días de antigüedad.`
    );
  } catch (error: any) {
    console.warn(`⚠️ Error al limpiar descargas: ${error.message}${permissionHint(error)}`);
  }
}

export function commandExists(cmd: string): boolean {
  try {
    execSync(`command -v ${cmd}`, { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/**
 * Limpia el caché de un gestor de paquetes usando su propio comando
 * (más seguro que borrar la carpeta a mano, evita corromper el índice del caché).
 */
export function runCacheCommand(label: string, cmd: string, dryRun: boolean): void {
  if (dryRun) {
    console.log(`  [dry-run] ejecutaría: ${cmd}`);
    return;
  }
  try {
    execSync(cmd, { stdio: ['ignore', 'ignore', 'pipe'] });
    console.log(`✅ ${label} limpiado con éxito.`);
  } catch (error: any) {
    const detail = error.stderr ? error.stderr.toString().trim() : error.message;
    console.warn(`⚠️ Error al limpiar ${label}: ${detail}`);
  }
}

// -y/--yes salta el prompt (uso en cron/CI); --dry-run nunca borra, tampoco pregunta
export function shouldConfirm(argv: string[], dryRun: boolean): boolean {
  const skip = argv.includes('-y') || argv.includes('--yes');
  return !dryRun && !skip;
}

export async function confirm(promptText: string): Promise<boolean> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question(promptText);
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

async function main(): Promise<void> {
  // Los targets de macOS no existen fuera de macOS, pero ~/Downloads y `docker system prune`
  // sí, así que sin este guard el flujo destructivo corre igual en Linux.
  if (process.platform !== 'darwin') {
    console.error(`superclean es solo para macOS (detectado: ${process.platform}).`);
    process.exit(1);
  }

  // Un HOME roto vuelve los targets rutas del sistema: con HOME=/ esto limpiaría /Library/Caches.
  // ponytail: dirname !== '/' basta para bloquear /, /tmp y /Users, y resolve() mata `/Users/../etc`.
  // No valida que el home sea el del uid actual; si aparece el caso, comparar contra os.userInfo().
  if (!HOME || HOME !== path.resolve(HOME) || path.dirname(HOME) === '/' || !fs.existsSync(HOME)) {
    console.error(`Ruta Home inválida (${HOME || 'sin definir'}): superclean no puede continuar.`);
    process.exit(1);
  }

  const bigFilesArgs = resolveBigFilesArgs(process.argv, HOME);
  if (bigFilesArgs) {
    findLargeFiles(bigFilesArgs.scanDir, bigFilesArgs.minSizeMB, bigFilesArgs.limit);
    return;
  }

  const config = loadConfig(path.join(HOME, '.superclean.json'));
  const dryRun = process.argv.includes('--dry-run');

  if (shouldConfirm(process.argv, dryRun)) {
    const confirmed = await confirm('Esto va a borrar cachés, logs, papelera, descargas viejas, y limpiar Docker/npm/yarn/Homebrew. ¿Continuar? [y/N] ');
    if (!confirmed) {
      console.log('Cancelado, no se borró nada.');
      return;
    }
  }

  console.log(dryRun ? '🚀 Simulando mantenimiento de macOS (dry-run, no se borra nada)...' : '🚀 Iniciando mantenimiento de macOS...');
  console.log('--------------------------------------------');

  if (config.userCaches) {
    console.log('Borrando cachés de usuario...');
    cleanDirectoryContent(TARGETS.userCaches, dryRun);
  }

  if (config.userLogs) {
    console.log('\nBorrando logs de usuario...');
    cleanDirectoryContent(TARGETS.userLogs, dryRun);
  }

  if (config.trash) {
    console.log('\nVaciando la papelera de reciclaje...');
    cleanDirectoryContent(TARGETS.trash, dryRun);
  }

  if (config.downloads) {
    console.log(`\nRevisando descargas antiguas (más de ${config.downloadsMaxAgeDays} días)...`);
    cleanOldDownloads(TARGETS.downloads, config.downloadsMaxAgeDays, dryRun);
  }

  if (config.xcodeDerivedData && fs.existsSync(TARGETS.xcodeDerivedData)) {
    console.log('\nBorrando Xcode DerivedData (libera bastante espacio)...');
    cleanDirectoryContent(TARGETS.xcodeDerivedData, dryRun);
  }

  if (config.safariCache) {
    console.log('\nBorrando caché de Safari...');
    cleanDirectoryContent(TARGETS.safariCache, dryRun);
  }

  if (config.npmCache && commandExists('npm')) {
    console.log('\nLimpiando caché de npm...');
    runCacheCommand('caché de npm', 'npm cache clean --force', dryRun);
  }

  if (config.yarnCache && commandExists('yarn')) {
    console.log('\nLimpiando caché de yarn...');
    runCacheCommand('caché de yarn', 'yarn cache clean', dryRun);
  }

  if (config.homebrewCache && commandExists('brew')) {
    console.log('\nLimpiando caché de Homebrew...');
    runCacheCommand('caché de Homebrew', 'brew cleanup -s', dryRun);
  }

  if (config.dockerCleanup && commandExists('docker')) {
    console.log('\nLimpiando Docker (containers detenidos, redes e imágenes sin usar)...');
    const dockerCmd = config.dockerPruneAll
      ? 'docker system prune -a --volumes -f'
      : 'docker system prune -f';
    runCacheCommand('Docker', dockerCmd, dryRun);
  }

  console.log('--------------------------------------------');
  console.log(dryRun ? '✨ Simulación completada, nada fue borrado ✨' : '✨ ¡Limpieza completada con éxito! ✨');
  console.log('💡 Tip: para node_modules antiguos que ocupan espacio, usa `npx npkill` (interactivo, dejas elegir qué borrar).');
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
