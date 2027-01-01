const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('path');
const { Client } = require('minecraft-launcher-core');
const fs = require('fs');
const crypto = require('crypto');
const https = require('https');
const http = require('http');
const { exec, spawn } = require('child_process');

// Node.js 16 (Electron 22 for Windows 7 / 8 / 8.1) fetch polyfill
if (typeof globalThis.fetch !== 'function') {
  globalThis.fetch = function node16Fetch(urlStr, opts = {}) {
    return new Promise((resolve, reject) => {
      try {
        const parsed = new URL(urlStr);
        const mod = parsed.protocol === 'http:' ? http : https;
        const method = opts.method || 'GET';
        const headers = Object.assign({}, opts.headers || {});
        const req = mod.request(parsed, { method, headers }, (res) => {
          if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
            const nextUrl = new URL(res.headers.location, parsed).toString();
            node16Fetch(nextUrl, opts).then(resolve).catch(reject);
            res.resume();
            return;
          }
          const chunks = [];
          res.on('data', c => chunks.push(c));
          res.on('end', () => {
            const buf = Buffer.concat(chunks);
            resolve({
              ok: res.statusCode >= 200 && res.statusCode < 300,
              status: res.statusCode,
              statusText: res.statusMessage || '',
              headers: res.headers,
              arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
              text: async () => buf.toString('utf8'),
              json: async () => JSON.parse(buf.toString('utf8'))
            });
          });
        });
        req.on('error', reject);
        if (opts.signal) {
          if (opts.signal.aborted) { req.destroy(new Error('Aborted')); return; }
          opts.signal.addEventListener('abort', () => req.destroy(new Error('Aborted')), { once: true });
        }
        if (opts.body) req.write(opts.body);
        req.end();
      } catch (err) {
        reject(err);
      }
    });
  };
}

// Load Developer Config if exists from multiple possible locations
function getDevConfigPath() {
  const candidates = [
    'C:\\Users\\asdsa\\Desktop\\GG Launcher\\update_config.json',
    path.join(app.getPath('desktop'), 'GG Launcher', 'update_config.json'),
    path.join(__dirname, 'update_config.json'),
    path.join(app.getPath('userData'), 'update_config.json'),
    path.join(path.dirname(process.execPath), 'update_config.json')
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return path.join(app.getPath('userData'), 'update_config.json');
}

function getProjectRoot() {
  if (devConfig?.projectDir && fs.existsSync(path.join(devConfig.projectDir, 'package.json'))) {
    return devConfig.projectDir;
  }
  if (!app.isPackaged && fs.existsSync(path.join(__dirname, 'package.json'))) {
    return __dirname;
  }
  const candidates = [
    'C:\\Users\\asdsa\\Desktop\\GG Launcher',
    path.join(app.getPath('desktop'), 'GG Launcher')
  ];
  for (const c of candidates) {
    if (fs.existsSync(path.join(c, 'package.json'))) return c;
  }
  return 'C:\\Users\\asdsa\\Desktop\\GG Launcher';
}

const devConfigPath = getDevConfigPath();
let devConfig = null;
if (fs.existsSync(devConfigPath)) {
  try {
    devConfig = JSON.parse(fs.readFileSync(devConfigPath, 'utf8'));
  } catch (e) {}
}

let mainWindow;
let splashWindow;

function createSplashWindow() {
  splashWindow = new BrowserWindow({
    width: 420,
    height: 280,
    frame: false,
    transparent: true,
    resizable: false,
    alwaysOnTop: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true
    }
  });

  splashWindow.loadFile('splash.html');
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1000,
    height: 650,
    minWidth: 900,
    minHeight: 600,
    frame: false,
    transparent: true,
    resizable: true,
    show: false, // Start hidden to let ready-to-show transition smoothly
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: true
    }
  });

  mainWindow.loadFile('index.html');

  mainWindow.once('ready-to-show', async () => {
    try {
      // 1. Check if we should search for updates (bypass if local developer mode is active)
      const isDev = devConfig && devConfig.isDeveloper;
      if (!isDev) {
        if (splashWindow) {
          splashWindow.webContents.executeJavaScript(`if(document.querySelector('.loading-status')) document.querySelector('.loading-status').textContent = 'Sprawdzanie aktualizacji...';`);
        }
        
        const updateInfo = await checkForUpdates();
        if (updateInfo) {
          if (splashWindow) {
            splashWindow.webContents.executeJavaScript(`if(document.querySelector('.loading-status')) document.querySelector('.loading-status').textContent = 'Pobieranie aktualizacji (0%)...';`);
          }
          
          const tempDir = app.getPath('temp');
          const destPath = path.join(tempDir, 'gg-launcher-setup-update.exe');
          
          // Download the installer
          await downloadUpdateFile(updateInfo.downloadUrl, destPath, (percent) => {
            if (splashWindow) {
              splashWindow.webContents.executeJavaScript(`if(document.querySelector('.loading-status')) document.querySelector('.loading-status').textContent = 'Pobieranie aktualizacji (${percent}%)...';`);
            }
          });
          
          if (splashWindow) {
            splashWindow.webContents.executeJavaScript(`if(document.querySelector('.loading-status')) document.querySelector('.loading-status').textContent = 'Uruchamianie instalatora...';`);
          }
          
          // Execute installer
          const { spawn } = require('child_process');
          const child = spawn(destPath, [], { detached: true, stdio: 'ignore' });
          child.unref();
          app.quit();
          return;
        }
      }
    } catch (err) {
      console.error('Błąd aktualizacji:', err);
      if (splashWindow) {
        splashWindow.webContents.executeJavaScript(`if(document.querySelector('.loading-status')) document.querySelector('.loading-status').textContent = 'Błąd aktualizacji, uruchamianie...';`);
      }
      await new Promise(r => setTimeout(r, 1500));
    }

    // Show splash screen for 1.8 seconds, then reveal the main window
    setTimeout(() => {
      if (splashWindow) {
        splashWindow.close();
        splashWindow = null;
      }
      mainWindow.show();
    }, 1800);
  });
}

app.whenReady().then(() => {
  createSplashWindow();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// IPC Window Controls
ipcMain.on('window-minimize', () => {
  if (mainWindow) mainWindow.minimize();
});

ipcMain.on('window-maximize', () => {
  if (mainWindow) {
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
    } else {
      mainWindow.maximize();
    }
  }
});

ipcMain.on('window-close', () => {
  if (mainWindow) mainWindow.close();
});


// Directory Selection
ipcMain.handle('select-directory', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory']
  });
  if (result.canceled) {
    return null;
  } else {
    return result.filePaths[0];
  }
});

// Gemini AI Chat – called from renderer, executes in main process
ipcMain.handle('gemini-chat', async (event, { apiKey, model, history, systemPrompt }) => {
  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
    const body = {
      system_instruction: { parts: [{ text: systemPrompt }] },
      contents: history,
      generationConfig: { temperature: 0.3, maxOutputTokens: 8192 },
      safetySettings: [
        { category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold: 'BLOCK_LOW_AND_ABOVE' },
        { category: 'HARM_CATEGORY_HATE_SPEECH',       threshold: 'BLOCK_MEDIUM_AND_ABOVE' }
      ]
    };
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const data = await res.json();
    if (!res.ok) {
      return { success: false, error: data?.error?.message || `HTTP ${res.status}` };
    }
    const reply = data?.candidates?.[0]?.content?.parts?.[0]?.text || '(Brak odpowiedzi)';
    return { success: true, reply };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Helper to create a valid JAR / ZIP buffer in pure Node.js
function createSimpleJar(files) {
  const localHeaders = [];
  const centralHeaders = [];
  let offset = 0;

  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = ((c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1));
    crcTable[i] = c;
  }

  function calcCrc(buf) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < buf.length; i++) c = (c >>> 8) ^ crcTable[(c ^ buf[i]) & 0xFF];
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  for (const f of files) {
    const pBuf = Buffer.from(f.path.replace(/\\/g, '/'), 'utf8');
    const dBuf = Buffer.isBuffer(f.content) ? f.content : Buffer.from(f.content, 'utf8');
    const crc = calcCrc(dBuf);

    const lh = Buffer.alloc(30 + pBuf.length);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0, 6);
    lh.writeUInt16LE(0, 8);
    lh.writeUInt16LE(0, 10);
    lh.writeUInt16LE(0, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(dBuf.length, 18);
    lh.writeUInt32LE(dBuf.length, 22);
    lh.writeUInt16LE(pBuf.length, 26);
    lh.writeUInt16LE(0, 28);
    pBuf.copy(lh, 30);

    localHeaders.push(lh, dBuf);

    const ch = Buffer.alloc(46 + pBuf.length);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0, 8);
    ch.writeUInt16LE(0, 10);
    ch.writeUInt16LE(0, 12);
    ch.writeUInt16LE(0, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(dBuf.length, 20);
    ch.writeUInt32LE(dBuf.length, 24);
    ch.writeUInt16LE(pBuf.length, 28);
    ch.writeUInt16LE(0, 30);
    ch.writeUInt16LE(0, 32);
    ch.writeUInt16LE(0, 34);
    ch.writeUInt16LE(0, 36);
    ch.writeUInt32LE(0, 38);
    ch.writeUInt32LE(offset, 42);
    pBuf.copy(ch, 46);

    centralHeaders.push(ch);
    offset += lh.length + dBuf.length;
  }

  const cdOffset = offset;
  let cdSize = 0;
  centralHeaders.forEach(h => cdSize += h.length);

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(cdOffset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localHeaders, ...centralHeaders, eocd]);
}

// Install AI Generated Mod as a REAL multi-file Gradle project (instead of a single raw .java file)
ipcMain.handle('install-ai-mod', async (event, options) => {
  try {
    const { gameDirectory, modName, code, loader, mcVersion } = options || {};
    const gameRoot = gameDirectory || path.join(app.getPath('appData'), '.minecraft');

    const displayName = (modName || 'GG AI Mod').trim();
    const sanitizedName = displayName.replace(/[^a-zA-Z0-9_]/g, '_') || 'GG_AI_Mod';
    const classBase = sanitizedName.replace(/(^|_)+([a-zA-Z0-9])/g, (_, __, ch) => ch.toUpperCase()).replace(/[^a-zA-Z0-9]/g, '') || 'GgAiMod';
    const modId = sanitizedName.toLowerCase().replace(/[^a-z0-9_]/g, '_').replace(/^_+/, '') || 'gg_ai_mod';
    const targetMc = (mcVersion || '1.21.1').trim();

    const loaderLower = (loader || 'fabric').toLowerCase();
    const isQuilt = loaderLower.includes('quilt');
    const isForge = loaderLower.includes('forge') && !loaderLower.includes('neo');
    const isNeoForge = loaderLower.includes('neoforge');
    const isFabric = !isQuilt && !isForge && !isNeoForge; // Default Fabric / GG Loader

    const projectsRoot = path.join(gameRoot, 'gg_ai_projects');
    const projectDir = path.join(projectsRoot, sanitizedName);
    const javaPkgDir = path.join(projectDir, 'src', 'main', 'java', 'com', 'ggai', modId);
    const registryDir = path.join(javaPkgDir, 'registry');
    const mixinDir = path.join(javaPkgDir, 'mixin');
    const resDir = path.join(projectDir, 'src', 'main', 'resources');
    const assetsDir = path.join(resDir, 'assets', modId);
    const langDir = path.join(assetsDir, 'lang');

    [registryDir, mixinDir, langDir, path.join(assetsDir, 'textures', 'item'), path.join(assetsDir, 'textures', 'block'), path.join(assetsDir, 'models', 'item'), path.join(assetsDir, 'models', 'block'), path.join(assetsDir, 'blockstates')].forEach(d => {
      if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
    });

    const writeProjectFile = (relPath, content) => {
      const full = path.join(projectDir, relPath);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content, typeof content === 'string' ? 'utf8' : undefined);
    };

    // 1. Gradle build scaffolding
    const settingsGradle = `pluginManagement {
    repositories {
        maven { name = 'Fabric'; url = 'https://maven.fabricmc.net/' }
        maven { name = 'Quilt'; url = 'https://maven.quiltmc.org/repository/release/' }
        maven { name = 'Forge'; url = 'https://maven.minecraftforge.net/' }
        mavenCentral()
        gradlePluginPortal()
    }
}
rootProject.name = '${sanitizedName}'
`;
    const gradleProps = `org.gradle.jvmargs=-Xmx2G
minecraft_version=${targetMc}
loader_version=0.16.9
fabric_api_version=0.105.0+${targetMc}
mod_version=1.0.0
maven_group=com.ggai.${modId}
archives_base_name=${modId}
`;
    const buildGradle = isForge ? `plugins {
    id 'java'
}
version = project.mod_version
group = project.maven_group
java { toolchain { languageVersion = JavaLanguageVersion.of(21) } }
repositories { mavenCentral(); maven { url = 'https://maven.minecraftforge.net/' } }
` : `plugins {
    id 'fabric-loom' version '1.7-SNAPSHOT'
    id 'maven-publish'
}
version = project.mod_version
group = project.maven_group
base { archivesName = project.archives_base_name }
repositories { mavenCentral() }
dependencies {
    minecraft "com.mojang:minecraft:\${project.minecraft_version}"
    mappings loom.officialMojangMappings()
    modImplementation "net.fabricmc:fabric-loader:\${project.loader_version}"
    modImplementation "net.fabricmc.fabric-api:fabric-api:\${project.fabric_api_version}"
}
processResources {
    inputs.property "version", project.version
    filesMatching(["fabric.mod.json", "quilt.mod.json"]) {
        expand "version": project.version
    }
}
java {
    withSourcesJar()
    sourceCompatibility = JavaVersion.VERSION_21
    targetCompatibility = JavaVersion.VERSION_21
}
`;

    writeProjectFile('settings.gradle', settingsGradle);
    writeProjectFile('gradle.properties', gradleProps);
    writeProjectFile('build.gradle', buildGradle);

    // 2. Loader metadata
    if (isQuilt) {
      writeProjectFile('src/main/resources/quilt.mod.json', JSON.stringify({
        schema_version: 1,
        quilt_loader: {
          group: `com.ggai.${modId}`,
          id: modId,
          version: '${version}',
          metadata: {
            name: displayName,
            description: 'Mod wygenerowany jako pełny projekt wieloplikowy przez GG AI w GG Launcher.',
            contributors: { 'GG AI': 'Author' },
            license: 'MIT'
          },
          intermediate_mappings: 'net.fabricmc:intermediary',
          entrypoints: {
            init: `com.ggai.${modId}.${classBase}`,
            client_init: `com.ggai.${modId}.${classBase}Client`
          },
          depends: [
            { id: 'quilt_loader', versions: '>=0.25.0' },
            { id: 'minecraft', versions: `>=${targetMc}` }
          ]
        },
        mixin: `${modId}.mixins.json`
      }, null, 2));
    } else if (isForge || isNeoForge) {
      const tomlPath = isNeoForge ? 'src/main/resources/META-INF/neoforge.mods.toml' : 'src/main/resources/META-INF/mods.toml';
      writeProjectFile(tomlPath, `modLoader="javafml"
loaderVersion="[47,)"
license="MIT"
[[mods]]
modId="${modId}"
version="1.0.0"
displayName="${displayName}"
authors="GG AI"
description='''Pełny projekt modu wygenerowany przez GG AI w GG Launcher.'''
`);
    } else {
      writeProjectFile('src/main/resources/fabric.mod.json', JSON.stringify({
        schemaVersion: 1,
        id: modId,
        version: '${version}',
        name: displayName,
        description: 'Mod wygenerowany jako pełny projekt wieloplikowy przez GG AI w GG Launcher.',
        authors: ['GG AI'],
        license: 'MIT',
        environment: '*',
        entrypoints: {
          main: [`com.ggai.${modId}.${classBase}`],
          client: [`com.ggai.${modId}.${classBase}Client`]
        },
        mixins: [`${modId}.mixins.json`],
        depends: {
          fabricloader: '>=0.15.0',
          minecraft: `>=${targetMc}`,
          java: '>=21',
          'fabric-api': '*'
        }
      }, null, 2));
    }

    // 3. Mixin config + example mixin
    writeProjectFile(`src/main/resources/${modId}.mixins.json`, JSON.stringify({
      required: true,
      package: `com.ggai.${modId}.mixin`,
      compatibilityLevel: 'JAVA_21',
      mixins: ['ExampleMixin'],
      injectors: { defaultRequire: 1 }
    }, null, 2));

    writeProjectFile(`src/main/java/com/ggai/${modId}/mixin/ExampleMixin.java`, `package com.ggai.${modId}.mixin;

import net.minecraft.server.MinecraftServer;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

@Mixin(MinecraftServer.class)
public class ExampleMixin {
    @Inject(at = @At("HEAD"), method = "loadLevel")
    private void onLoadLevel(CallbackInfo info) {
        // Punkt wstrzyknięcia kodu wygenerowany przez GG AI
    }
}
`);

    // 4. Multi-file Java architecture (Main, Client, ModItems, ModBlocks, AI logic)
    writeProjectFile(`src/main/java/com/ggai/${modId}/${classBase}.java`, `package com.ggai.${modId};

import com.ggai.${modId}.registry.ModBlocks;
import com.ggai.${modId}.registry.ModItems;
import net.fabricmc.api.ModInitializer;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

public class ${classBase} implements ModInitializer {
    public static final String MOD_ID = "${modId}";
    public static final Logger LOGGER = LoggerFactory.getLogger(MOD_ID);

    @Override
    public void onInitialize() {
        LOGGER.info("[GG AI] Inicjalizacja modu {}...", MOD_ID);
        ModItems.register();
        ModBlocks.register();
    }
}
`);

    writeProjectFile(`src/main/java/com/ggai/${modId}/${classBase}Client.java`, `package com.ggai.${modId};

import net.fabricmc.api.ClientModInitializer;

public class ${classBase}Client implements ClientModInitializer {
    @Override
    public void onInitializeClient() {
        ${classBase}.LOGGER.info("[GG AI] Inicjalizacja klienta modu {}...", ${classBase}.MOD_ID);
    }
}
`);

    writeProjectFile(`src/main/java/com/ggai/${modId}/registry/ModItems.java`, `package com.ggai.${modId}.registry;

import com.ggai.${modId}.${classBase};

public class ModItems {
    public static void register() {
        ${classBase}.LOGGER.info("[GG AI] Rejestracja przedmiotów dla {}", ${classBase}.MOD_ID);
    }
}
`);

    writeProjectFile(`src/main/java/com/ggai/${modId}/registry/ModBlocks.java`, `package com.ggai.${modId}.registry;

import com.ggai.${modId}.${classBase};

public class ModBlocks {
    public static void register() {
        ${classBase}.LOGGER.info("[GG AI] Rejestracja bloków dla {}", ${classBase}.MOD_ID);
    }
}
`);

    // Save AI generated code as a separate documented source module
    if (code && String(code).trim()) {
      writeProjectFile(`src/main/java/com/ggai/${modId}/ai/${classBase}GeneratedLogic.java`, String(code));
    }

    // 5. Translations
    const langObj = { [`item.${modId}.custom`]: displayName };
    writeProjectFile(`src/main/resources/assets/${modId}/lang/en_us.json`, JSON.stringify(langObj, null, 2));
    writeProjectFile(`src/main/resources/assets/${modId}/lang/pl_pl.json`, JSON.stringify(langObj, null, 2));

    // 6. Include AI generated textures, models, blockstates
    if (options.generatedAssets && Array.isArray(options.generatedAssets)) {
      for (const asset of options.generatedAssets) {
        const { type, id, base64 } = asset;
        const buffer = Buffer.from(base64, 'base64');
        if (type === 'item') {
          writeProjectFile(`src/main/resources/assets/${modId}/textures/item/${id}.png`, buffer);
          writeProjectFile(`src/main/resources/assets/${modId}/models/item/${id}.json`, JSON.stringify({
            parent: 'item/generated',
            textures: { layer0: `${modId}:item/${id}` }
          }, null, 2));
        } else if (type === 'block') {
          writeProjectFile(`src/main/resources/assets/${modId}/textures/block/${id}.png`, buffer);
          writeProjectFile(`src/main/resources/assets/${modId}/models/block/${id}.json`, JSON.stringify({
            parent: 'block/cube_all',
            textures: { all: `${modId}:block/${id}` }
          }, null, 2));
          writeProjectFile(`src/main/resources/assets/${modId}/models/item/${id}.json`, JSON.stringify({
            parent: `${modId}:block/${id}`
          }, null, 2));
          writeProjectFile(`src/main/resources/assets/${modId}/blockstates/${id}.json`, JSON.stringify({
            variants: { '': { model: `${modId}:block/${id}` } }
          }, null, 2));
        }
      }
    }

    // 7. README explaining real compilation (no fake single-script jar!)
    writeProjectFile('README.md', `# ${displayName} (GG AI Mod Project)

Ten projekt został wygenerowany przez **GG AI** w **GG Launcher v1.0.4** jako **pełna wieloplikowa struktura modu** (nie pojedynczy skrypt Java!).

## Struktura projektu
- \`build.gradle\`, \`settings.gradle\`, \`gradle.properties\` — konfiguracja Gradle
- \`src/main/resources/fabric.mod.json\` (lub \`quilt.mod.json\` / \`META-INF/mods.toml\`) — metadane modu
- \`src/main/resources/${modId}.mixins.json\` — konfiguracja Mixin
- \`src/main/java/com/ggai/${modId}/${classBase}.java\` — główny entrypoint
- \`src/main/java/com/ggai/${modId}/${classBase}Client.java\` — entrypoint klienta
- \`src/main/java/com/ggai/${modId}/registry/ModItems.java\` — rejestr przedmiotów
- \`src/main/java/com/ggai/${modId}/registry/ModBlocks.java\` — rejestr bloków
- \`src/main/java/com/ggai/${modId}/mixin/ExampleMixin.java\` — przykładowy mixin
- \`src/main/java/com/ggai/${modId}/ai/${classBase}GeneratedLogic.java\` — kod logiczny wygenerowany przez AI

## Jak skompilować do prawdziwego pliku .jar?
1. Otwórz ten folder w terminalu lub IntelliJ IDEA.
2. Uruchom \`gradle build\` (lub \`./gradlew build\` po dodaniu Gradle wrappera).
3. Gotowy, skompilowany plik \`.jar\` znajdziesz w \`build/libs/\` — wrzuć go do folderu \`.minecraft/mods\`.
`);

    return {
      success: true,
      projectPath: projectDir,
      message: `✓ Wygenerowano pełny wieloplikowy projekt modu '${sanitizedName}' (Gradle + Java + Mixins + Assets) w:\n${projectDir}\n\nTo NIE jest już pojedynczy skrypt wrzucony do .jar — otwórz README.md w tym folderze, aby skompilować prawdziwy plik .jar.`
    };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Fetch skin image and convert to base64 to bypass renderer CORS
ipcMain.handle('fetch-image-base64', async (event, url) => {
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const arrayBuffer = await res.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    const mimeType = res.headers.get('content-type') || 'image/png';
    return { success: true, base64: `data:${mimeType};base64,${buffer.toString('base64')}` };
  } catch (err) {
    return { success: false, error: err.message };
  }
});






// Fetch Premium Profile UUID from Mojang API
ipcMain.handle('get-premium-uuid', async (event, username) => {
  try {
    const response = await fetch(`https://api.mojang.com/users/profiles/minecraft/${username}`);
    if (response.status === 200) {
      const data = await response.json();
      return { exists: true, uuid: data.id, name: data.name };
    }
    return { exists: false, uuid: null };
  } catch (err) {
    return { exists: false, uuid: null, error: err.message };
  }
});

// Save Custom Skin File and create Resource Pack
ipcMain.handle('save-custom-skin', async (event, options) => {
  try {
    const { gameDirectory, skinBase64, gameVersion } = options;
    const gameRoot = gameDirectory || path.join(app.getPath('appData'), '.minecraft');
    
    const rpDir = path.join(gameRoot, 'resourcepacks', 'GG_Launcher_Skins');
    const entityDir = path.join(rpDir, 'assets', 'minecraft', 'textures', 'entity');
    const playerWideDir = path.join(entityDir, 'player', 'wide');
    const playerSlimDir = path.join(entityDir, 'player', 'slim');
    
    // Create all required directories for legacy and modern Minecraft versions
    [entityDir, playerWideDir, playerSlimDir].forEach(d => {
      if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
    });
    
    // Strip data URL header and convert to binary buffer
    const base64Data = skinBase64.replace(/^data:image\/png;base64,/, '');
    const buffer = Buffer.from(base64Data, 'base64');
    
    // Write skin textures to all possible paths (legacy 1.12-1.18 and modern 1.19+)
    const defaultSkinNames = ['steve.png', 'alex.png', 'ari.png', 'efe.png', 'kai.png', 'makena.png', 'noor.png', 'sunny.png', 'zuri.png'];
    defaultSkinNames.forEach(name => {
      fs.writeFileSync(path.join(entityDir, name), buffer);
      fs.writeFileSync(path.join(playerWideDir, name), buffer);
      fs.writeFileSync(path.join(playerSlimDir, name), buffer);
    });
    
    let packFormat = 15;
    if (gameVersion) {
      if (gameVersion.startsWith('1.8') || gameVersion.startsWith('1.9') || gameVersion.startsWith('1.10')) packFormat = 2;
      else if (gameVersion.startsWith('1.11') || gameVersion.startsWith('1.12')) packFormat = 3;
      else if (gameVersion.startsWith('1.13') || gameVersion.startsWith('1.14')) packFormat = 4;
      else if (gameVersion.startsWith('1.15')) packFormat = 5;
      else if (gameVersion.startsWith('1.16')) packFormat = 6;
      else if (gameVersion.startsWith('1.17')) packFormat = 7;
      else if (gameVersion.startsWith('1.18')) packFormat = 8;
      else if (gameVersion.startsWith('1.19.1') || gameVersion.startsWith('1.19.2')) packFormat = 9;
      else if (gameVersion.startsWith('1.19')) packFormat = 15;
      else if (gameVersion.startsWith('1.20.5') || gameVersion.startsWith('1.20.6')) packFormat = 32;
      else if (gameVersion.startsWith('1.20.3') || gameVersion.startsWith('1.20.4')) packFormat = 22;
      else if (gameVersion.startsWith('1.20.2')) packFormat = 18;
      else if (gameVersion.startsWith('1.20')) packFormat = 15;
      else if (gameVersion.startsWith('1.21')) packFormat = 34;
    }

    // Write pack.mcmeta with compatible pack format
    const mcmeta = {
      pack: {
        pack_format: packFormat,
        description: 'GG Launcher Custom Skin Pack'
      }
    };
    fs.writeFileSync(path.join(rpDir, 'pack.mcmeta'), JSON.stringify(mcmeta, null, 2));
    
    // Auto-enable the Resource Pack in options.txt if it exists
    const optionsPath = path.join(gameRoot, 'options.txt');
    if (fs.existsSync(optionsPath)) {
      let content = fs.readFileSync(optionsPath, 'utf8');
      const lines = content.split(/\r?\n/);
      let found = false;
      
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].startsWith('resourcePacks:')) {
          found = true;
          const jsonStr = lines[i].slice(14).trim();
          try {
            let packs = JSON.parse(jsonStr);
            if (!Array.isArray(packs)) packs = [];
            
            // Wyczyść ewentualne stare wpisy z naszą paczką
            packs = packs.filter(p => !p.includes('GG_Launcher_Skins'));
            
            // W Minecraft paczki o najwyższym priorytecie znajdują się na końcu listy (overriding)
            packs.push("file/GG_Launcher_Skins");
            
            // Upewnij się, że "vanilla" jest zawsze jako pierwsze na liście (baza)
            if (packs.includes("vanilla")) {
              packs = packs.filter(p => p !== "vanilla");
              packs.unshift("vanilla");
            }
            
            lines[i] = 'resourcePacks:' + JSON.stringify(packs);
          } catch (e) {
            // Bezpieczny fallback w przypadku uszkodzonego formatu JSON w starych wersjach
            if (!lines[i].includes('GG_Launcher_Skins')) {
              lines[i] = 'resourcePacks:["vanilla","file/GG_Launcher_Skins"]';
            }
          }
          break;
        } else if (lines[i].startsWith('incompatibleResourcePacks:')) {
          let val = lines[i].substring(lines[i].indexOf(':') + 1);
          try {
            let parsed = JSON.parse(val);
            parsed = parsed.filter(p => p !== 'file/GG_Launcher_Skins');
            lines[i] = `incompatibleResourcePacks:${JSON.stringify(parsed)}`;
          } catch (e) {}
        }
      }
      
      if (!found) {
        lines.push('resourcePacks:["vanilla","file/GG_Launcher_Skins"]');
      }
      
      fs.writeFileSync(optionsPath, lines.join('\n'), 'utf8');
    }
    
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Upload Skin to online hosting (tmpfiles.org) for SkinsRestorer / multiplayer support
ipcMain.handle('upload-skin-online', async (event, base64) => {
  try {
    const base64Data = base64.replace(/^data:image\/png;base64,/, '');
    const buffer = Buffer.from(base64Data, 'base64');
    
    // Create FormData and Blob natively (supported in Node 18/20+)
    const formData = new FormData();
    const blob = new Blob([buffer], { type: 'image/png' });
    formData.append('file', blob, 'skin.png');
    
    const response = await fetch('https://tmpfiles.org/api/v1/upload', {
      method: 'POST',
      body: formData
    });
    
    if (!response.ok) {
      throw new Error(`Błąd serwera hostingowego (status: ${response.status})`);
    }
    
    const resJson = await response.json();
    if (resJson.status === 'success' && resJson.data && resJson.data.url) {
      // Direct URL conversion: replace tmpfiles.org/ with tmpfiles.org/dl/
      const uploadUrl = resJson.data.url;
      const directUrl = uploadUrl.replace('tmpfiles.org/', 'tmpfiles.org/dl/');
      return { success: true, url: directUrl };
    } else {
      throw new Error(resJson.message || 'Niepoprawny format odpowiedzi serwera tmpfiles.org');
    }
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Version comparison helper for Forge/NeoForge version resolution
function compareVersions(v1, v2) {
  const parts1 = v1.split(/[-.+]/).map(x => isNaN(x) ? x : parseInt(x));
  const parts2 = v2.split(/[-.+]/).map(x => isNaN(x) ? x : parseInt(x));
  const len = Math.max(parts1.length, parts2.length);
  for (let i = 0; i < len; i++) {
    const p1 = parts1[i];
    const p2 = parts2[i];
    if (p1 === undefined) return -1;
    if (p2 === undefined) return 1;
    if (typeof p1 === 'number' && typeof p2 === 'number') {
      if (p1 !== p2) return p1 - p2;
    } else {
      const s1 = String(p1);
      const s2 = String(p2);
      if (s1 !== s2) return s1.localeCompare(s2);
    }
  }
  return 0;
}

// Download Mods into the profile's mods directory
ipcMain.handle('download-mods', async (event, options) => {
  try {
    const { gameDirectory, mods, loaderType, gameVersion } = options;
    const gameRoot = gameDirectory || path.join(app.getPath('appData'), '.minecraft');
    const modsDir = path.join(gameRoot, 'mods');
    const preserveSet = new Set(
      (Array.isArray(mods) ? mods : [])
        .filter(m => m && (m.localOnly || !m.url) && m.filename)
        .map(m => path.basename(m.filename).toLowerCase())
    );
    
    if (!fs.existsSync(modsDir)) {
      fs.mkdirSync(modsDir, { recursive: true });
    } else {
      // Clear existing jar files to avoid conflicts between different modpacks (preserve AI and local-only imported mods)
      if (mainWindow) mainWindow.webContents.send('launch-logs', '[MODPACK] Czyszczenie folderu mods...');
      const files = fs.readdirSync(modsDir);
      for (const file of files) {
        if (file.endsWith('.jar') && !file.includes('GG_AI_Mod') && !preserveSet.has(file.toLowerCase())) {
          try {
            fs.unlinkSync(path.join(modsDir, file));
          } catch (e) {
            if (mainWindow) mainWindow.webContents.send('launch-logs', `[MODPACK OSTRZEŻENIE] Nie udało się usunąć ${file}: ${e.message}`);
          }
        }
      }
    }

    let finalMods = [...mods];

    // Automatically fetch and deploy Fabric API mod for Fabric loader
    if (loaderType === 'Fabric' && gameVersion) {
      if (mainWindow) mainWindow.webContents.send('launch-logs', `[MODPACK] Wyszukiwanie Fabric API dla wersji ${gameVersion} na Modrinth...`);
      try {
        const modrinthUrl = `https://api.modrinth.com/v2/project/fabric-api/version?game_versions=["${gameVersion}"]&loaders=["fabric"]`;
        const res = await fetch(modrinthUrl, { headers: { 'User-Agent': 'Antigravity/GG-Launcher/1.0.0 (contact@example.com)' } });
        if (res.ok) {
          const data = await res.json();
          if (data && data.length > 0) {
            const latest = data[0];
            const file = latest.files.find(f => f.primary) || latest.files[0];
            finalMods.push({
              name: 'Fabric API',
              url: file.url,
              filename: file.filename
            });
            if (mainWindow) mainWindow.webContents.send('launch-logs', `[MODPACK] Dodano automatycznie Fabric API: ${file.filename}`);
          }
        }
      } catch (err) {
        if (mainWindow) mainWindow.webContents.send('launch-logs', `[MODPACK OSTRZEŻENIE] Nie udało się automatycznie pobrać Fabric API: ${err.message}`);
      }
    }
    
    for (const mod of finalMods) {
      if (!mod.url || !mod.filename) continue;
      const destPath = path.join(modsDir, mod.filename);
      
      if (fs.existsSync(destPath)) {
        if (mainWindow) mainWindow.webContents.send('launch-logs', `[MODPACK] Mod ${mod.name} jest już zainstalowany.`);
        continue;
      }
      
      if (mainWindow) mainWindow.webContents.send('launch-logs', `[MODPACK] Pobieranie: ${mod.name}...`);
      
      try {
        const response = await fetch(mod.url, { headers: { 'User-Agent': 'Antigravity/GG-Launcher/1.0.0 (contact@example.com)' } });
        if (!response.ok) {
          throw new Error(`Błąd HTTP ${response.status}`);
        }
        
        const buffer = Buffer.from(await response.arrayBuffer());
        fs.writeFileSync(destPath, buffer);
        
        if (mainWindow) mainWindow.webContents.send('launch-logs', `[MODPACK] Pobrano mod: ${mod.name}!`);
      } catch (dlErr) {
        if (mainWindow) mainWindow.webContents.send('launch-logs', `[MODPACK OSTRZEŻENIE] Nie udało się pobrać ${mod.name}: ${dlErr.message} - pominięto`);
      }
    }
    
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Install custom mod loaders (Fabric, Forge, NeoForge)
ipcMain.handle('install-loader', async (event, options) => {
  try {
    const { gameDirectory, loaderType, gameVersion, javaPath } = options;
    const gameRoot = gameDirectory || path.join(app.getPath('appData'), '.minecraft');
    
    if (mainWindow) mainWindow.webContents.send('launch-logs', `[LOADER] Rozpoczynanie weryfikacji silnika ${loaderType} dla wersji ${gameVersion}...`);

    if (loaderType === 'Vanilla') {
      return { success: true, versionId: gameVersion };
    }

    if (loaderType === 'Fabric' || loaderType === 'GGLoader') {
      const isGG = loaderType === 'GGLoader';
      const label = isGG ? 'GG Loader' : 'Fabric Loader';
      if (mainWindow) mainWindow.webContents.send('launch-logs', `[LOADER] Pobieranie listy wersji ${label} dla ${gameVersion}...`);
      const listRes = await fetch(`https://meta.fabricmc.net/v2/versions/loader/${gameVersion}`);
      if (!listRes.ok) throw new Error(`Nie udało się pobrać wersji ${label}: ${listRes.statusText}`);
      const loaders = await listRes.json();
      if (!loaders || loaders.length === 0) throw new Error(`Brak dostępnych wersji ${label} dla Minecraft ${gameVersion}`);

      const loaderVersion = loaders[0].loader.version;
      const versionName = isGG
        ? `gg-loader-${loaderVersion}-${gameVersion}`
        : `fabric-loader-${loaderVersion}-${gameVersion}`;
      const versionDir = path.join(gameRoot, 'versions', versionName);
      const jsonPath = path.join(versionDir, `${versionName}.json`);

      if (fs.existsSync(jsonPath)) {
        if (mainWindow) mainWindow.webContents.send('launch-logs', `[LOADER] ${label} ${loaderVersion} jest już zainstalowany.`);
        return { success: true, versionId: versionName };
      }

      if (mainWindow) mainWindow.webContents.send('launch-logs', `[LOADER] Pobieranie profilu ${label} ${loaderVersion}...`);
      const profileRes = await fetch(`https://meta.fabricmc.net/v2/versions/loader/${gameVersion}/${loaderVersion}/profile/json`);
      if (!profileRes.ok) throw new Error(`Nie udało się pobrać profilu ${label}: ${profileRes.statusText}`);
      const profile = await profileRes.json();

      profile.id = versionName;
      if (isGG) {
        profile.ggLoader = {
          name: 'GG Loader',
          version: `1.0.4+${loaderVersion}`,
          baseEngine: 'Knot / Fabric-compatible',
          gameVersion,
          createdBy: 'GG Launcher v1.0.4'
        };
      }

      if (!fs.existsSync(versionDir)) {
        fs.mkdirSync(versionDir, { recursive: true });
      }
      fs.writeFileSync(jsonPath, JSON.stringify(profile, null, 2), 'utf8');

      if (mainWindow) mainWindow.webContents.send('launch-logs', `[LOADER] ${label} został pomyślnie zainstalowany!`);
      return { success: true, versionId: versionName };
    }

    if (loaderType === 'Quilt') {
      if (mainWindow) mainWindow.webContents.send('launch-logs', `[LOADER] Pobieranie listy wersji Quilt Loader dla ${gameVersion}...`);
      const listRes = await fetch(`https://meta.quiltmc.org/v3/versions/loader/${gameVersion}`);
      if (!listRes.ok) throw new Error(`Nie udało się pobrać wersji Quilt: ${listRes.statusText}`);
      const loaders = await listRes.json();
      if (!loaders || loaders.length === 0) throw new Error(`Brak dostępnych wersji Quilt dla Minecraft ${gameVersion}`);

      const loaderVersion = loaders[0].loader.version;
      const versionName = `quilt-loader-${loaderVersion}-${gameVersion}`;
      const versionDir = path.join(gameRoot, 'versions', versionName);
      const jsonPath = path.join(versionDir, `${versionName}.json`);

      if (fs.existsSync(jsonPath)) {
        if (mainWindow) mainWindow.webContents.send('launch-logs', `[LOADER] Quilt Loader ${loaderVersion} jest już zainstalowany.`);
        return { success: true, versionId: versionName };
      }

      if (mainWindow) mainWindow.webContents.send('launch-logs', `[LOADER] Pobieranie profilu Quilt Loader ${loaderVersion}...`);
      const profileRes = await fetch(`https://meta.quiltmc.org/v3/versions/loader/${gameVersion}/${loaderVersion}/profile/json`);
      if (!profileRes.ok) throw new Error(`Nie udało się pobrać profilu Quilt: ${profileRes.statusText}`);
      const profile = await profileRes.json();

      profile.id = versionName;
      if (!fs.existsSync(versionDir)) {
        fs.mkdirSync(versionDir, { recursive: true });
      }
      fs.writeFileSync(jsonPath, JSON.stringify(profile, null, 2), 'utf8');

      if (mainWindow) mainWindow.webContents.send('launch-logs', `[LOADER] Quilt Loader został pomyślnie zainstalowany!`);
      return { success: true, versionId: versionName };
    }

    if (loaderType === 'Forge') {
      if (mainWindow) mainWindow.webContents.send('launch-logs', `[LOADER] Sprawdzanie dostępności Forge dla ${gameVersion} na Maven...`);
      
      const versionsDir = path.join(gameRoot, 'versions');

      // First check if Forge is already installed (any folder containing 'forge' and the game version, with valid JSON)
      if (fs.existsSync(versionsDir)) {
        const existingFolders = fs.readdirSync(versionsDir);
        const alreadyInstalled = existingFolders.find(f => {
          if (f.toLowerCase().includes('forge') && f.startsWith(gameVersion)) {
            const jsonPath = path.join(versionsDir, f, `${f}.json`);
            return fs.existsSync(jsonPath);
          }
          return false;
        });
        if (alreadyInstalled) {
          if (mainWindow) mainWindow.webContents.send('launch-logs', `[LOADER] Forge jest już zainstalowany: ${alreadyInstalled}`);
          return { success: true, versionId: alreadyInstalled };
        }
      }

      let forgeVersion = '';
      try {
        const metadataRes = await fetch('https://maven.minecraftforge.net/net/minecraftforge/forge/maven-metadata.xml');
        if (metadataRes.ok) {
          const xml = await metadataRes.text();
          const versions = [];
          const regex = /<version>([^<]+)<\/version>/g;
          let match;
          while ((match = regex.exec(xml)) !== null) {
            versions.push(match[1]);
          }
          const prefix = `${gameVersion}-`;
          const matching = versions.filter(v => v.startsWith(prefix));
          if (matching.length > 0) {
            matching.sort(compareVersions);
            forgeVersion = matching[matching.length - 1];
          }
        }
      } catch (err) {
        if (mainWindow) mainWindow.webContents.send('launch-logs', `[LOADER] Błąd odpytywania Maven: ${err.message}. Użycie fallbacku.`);
      }

      // Fallbacks if metadata fetch fails or is empty
      if (!forgeVersion) {
        const fallbacks = {
          '1.20.1': '1.20.1-47.3.0',
          '1.20.4': '1.20.4-49.1.0',
          '1.20.2': '1.20.2-48.1.0',
          '1.20': '1.20-46.0.14',
          '1.19.4': '1.19.4-45.3.0',
          '1.19.3': '1.19.3-44.1.23',
          '1.19.2': '1.19.2-43.3.0',
          '1.19.1': '1.19.1-41.1.0',
          '1.19': '1.19-41.1.0',
          '1.18.2': '1.18.2-40.2.21',
          '1.18.1': '1.18.1-39.1.2',
          '1.17.1': '1.17.1-37.1.1',
          '1.16.5': '1.16.5-36.2.39',
          '1.16.4': '1.16.4-35.1.37',
          '1.15.2': '1.15.2-31.2.57',
          '1.12.2': '1.12.2-14.23.5.2860',
          '1.7.10': '1.7.10-10.13.4.1614-1.7.10'
        };
        forgeVersion = fallbacks[gameVersion];
      }

      if (!forgeVersion) {
        throw new Error(`Nie udało się automatycznie dopasować wersji Forge dla Minecraft ${gameVersion}`);
      }

      const versionPart = forgeVersion.substring(gameVersion.length + 1);
      const versionName = `${gameVersion}-forge-${versionPart}`;

      if (mainWindow) mainWindow.webContents.send('launch-logs', `[LOADER] Pobieranie instalatora Forge: ${forgeVersion}...`);
      const installerUrl = `https://maven.minecraftforge.net/net/minecraftforge/forge/${forgeVersion}/forge-${forgeVersion}-installer.jar`;
      
      const tempDir = path.join(gameRoot, 'temp');
      if (!fs.existsSync(tempDir)) {
        fs.mkdirSync(tempDir, { recursive: true });
      }
      
      const installerPath = path.join(tempDir, `forge-${forgeVersion}-installer.jar`);
      const downloadRes = await fetch(installerUrl);
      if (!downloadRes.ok) throw new Error(`Błąd pobierania instalatora Forge: ${downloadRes.statusText}`);
      fs.writeFileSync(installerPath, Buffer.from(await downloadRes.arrayBuffer()));

      const profilesPath = path.join(gameRoot, 'launcher_profiles.json');
      if (!fs.existsSync(profilesPath)) {
        fs.writeFileSync(profilesPath, JSON.stringify({ profiles: {} }), 'utf8');
      }

      // Snapshot folders before install to detect what Forge creates
      const foldersBefore = fs.existsSync(versionsDir) ? fs.readdirSync(versionsDir) : [];

      if (mainWindow) mainWindow.webContents.send('launch-logs', `[LOADER] Uruchamianie instalatora Forge w tle (może to zająć chwilę)...`);
      
      let javaExe = 'java';
      if (javaPath && javaPath.trim() !== '') {
        javaExe = javaPath.trim().replace(/javaw\.exe$/i, 'java.exe').replace(/javaw$/i, 'java');
      }
      
      await new Promise((resolve, reject) => {
        const { spawn } = require('child_process');
        const child = spawn(javaExe, ['-jar', installerPath, '--installClient', gameRoot], {
          cwd: tempDir
        });

        child.stdout.on('data', (data) => {
          if (mainWindow) mainWindow.webContents.send('launch-logs', `[FORGE] ${data.toString().trim()}`);
        });

        child.stderr.on('data', (data) => {
          if (mainWindow) mainWindow.webContents.send('launch-logs', `[FORGE ERR] ${data.toString().trim()}`);
        });

        child.on('close', (code) => {
          if (code === 0) {
            resolve();
          } else {
            reject(new Error(`Instalator Forge zakończył z kodem: ${code}`));
          }
        });

        child.on('error', (err) => {
          reject(new Error(`Nie można uruchomić Java: ${err.message}. Sprawdź ścieżkę do Java w Ustawieniach.`));
        });
      });

      try { if (fs.existsSync(installerPath)) fs.unlinkSync(installerPath); } catch (e) {}

      // Detect which folder Forge created
      const foldersAfter = fs.existsSync(versionsDir) ? fs.readdirSync(versionsDir) : [];
      const newFolders = foldersAfter.filter(f => !foldersBefore.includes(f));
      let finalForgeVersion = versionName;
      if (newFolders.length > 0) {
        finalForgeVersion = newFolders[0];
      } else {
        const matchedFolder = foldersAfter.find(f =>
          f.toLowerCase().includes('forge') && f.startsWith(gameVersion)
        );
        if (matchedFolder) finalForgeVersion = matchedFolder;
      }

      if (mainWindow) mainWindow.webContents.send('launch-logs', `[LOADER] Forge zainstalowany! Wersja: ${finalForgeVersion}`);
      return { success: true, versionId: finalForgeVersion };
    }

    if (loaderType === 'NeoForge') {
      if (mainWindow) mainWindow.webContents.send('launch-logs', `[LOADER] Sprawdzanie dostępności NeoForge dla ${gameVersion} na Maven...`);

      const versionParts = gameVersion.split('.');
      const major = versionParts[1];
      const minor = versionParts[2] || '0';
      const prefix = `${major}.${minor}.`;

      let neoVersion = '';
      let isOldNeo = gameVersion === '1.20.1';

      try {
        const metadataUrl = isOldNeo 
          ? 'https://maven.neoforged.net/releases/net/neoforged/forge/maven-metadata.xml'
          : 'https://maven.neoforged.net/releases/net/neoforged/neoforge/maven-metadata.xml';

        const metadataRes = await fetch(metadataUrl);
        if (metadataRes.ok) {
          const xml = await metadataRes.text();
          const versions = [];
          const regex = /<version>([^<]+)<\/version>/g;
          let match;
          while ((match = regex.exec(xml)) !== null) {
            versions.push(match[1]);
          }

          const filterPrefix = isOldNeo ? '1.20.1-' : prefix;
          const matching = versions.filter(v => v.startsWith(filterPrefix));
          if (matching.length > 0) {
            matching.sort(compareVersions);
            neoVersion = matching[matching.length - 1];
          }
        }
      } catch (err) {
        if (mainWindow) mainWindow.webContents.send('launch-logs', `[LOADER] Błąd odpytywania Maven NeoForge: ${err.message}. Użycie fallbacku.`);
      }

      if (!neoVersion) {
        const fallbacks = {
          '1.20.1': '1.20.1-47.1.106',
          '1.20.4': '20.4.250',
          '1.20.6': '20.6.139',
          '1.21': '21.0.167',
          '1.21.1': '21.1.233'
        };
        neoVersion = fallbacks[gameVersion];
      }

      if (!neoVersion) {
        throw new Error(`Nie udało się automatycznie dopasować wersji NeoForge dla Minecraft ${gameVersion}`);
      }

      const versionNameFallback = isOldNeo 
        ? `1.20.1-neoforge-${neoVersion.substring(9)}` 
        : `neoforge-${neoVersion}`;
      
      const versionsDir = path.join(gameRoot, 'versions');
      let foundVersionName = '';

      if (fs.existsSync(versionsDir)) {
        const folders = fs.readdirSync(versionsDir);
        const matchStr = isOldNeo ? neoVersion.substring(9) : neoVersion;
        const matchedFolder = folders.find(f => {
          if (f.toLowerCase().includes('neoforge') && f.includes(matchStr)) {
            const jsonPath = path.join(versionsDir, f, `${f}.json`);
            return fs.existsSync(jsonPath);
          }
          return false;
        });
        if (matchedFolder) {
          foundVersionName = matchedFolder;
        }
      }

      if (foundVersionName) {
        if (mainWindow) mainWindow.webContents.send('launch-logs', `[LOADER] NeoForge ${neoVersion} jest już zainstalowany.`);
        return { success: true, versionId: foundVersionName };
      }

      if (mainWindow) mainWindow.webContents.send('launch-logs', `[LOADER] Pobieranie instalatora NeoForge: ${neoVersion}...`);
      
      const installerUrl = isOldNeo
        ? `https://maven.neoforged.net/releases/net/neoforged/forge/${neoVersion}/forge-${neoVersion}-installer.jar`
        : `https://maven.neoforged.net/releases/net/neoforged/neoforge/${neoVersion}/neoforge-${neoVersion}-installer.jar`;

      const tempDir = path.join(gameRoot, 'temp');
      if (!fs.existsSync(tempDir)) {
        fs.mkdirSync(tempDir, { recursive: true });
      }

      const installerPath = path.join(tempDir, `neoforge-${neoVersion}-installer.jar`);
      const downloadRes = await fetch(installerUrl);
      if (!downloadRes.ok) throw new Error(`Błąd pobierania instalatora NeoForge: ${downloadRes.statusText}`);
      fs.writeFileSync(installerPath, Buffer.from(await downloadRes.arrayBuffer()));

      const profilesPath = path.join(gameRoot, 'launcher_profiles.json');
      if (!fs.existsSync(profilesPath)) {
        fs.writeFileSync(profilesPath, JSON.stringify({ profiles: {} }), 'utf8');
      }

      const foldersBefore = fs.existsSync(versionsDir) ? fs.readdirSync(versionsDir) : [];

      if (mainWindow) mainWindow.webContents.send('launch-logs', `[LOADER] Uruchamianie instalatora NeoForge w tle (może to zająć chwilę)...`);
      
      let javaExe = 'java';
      if (javaPath && javaPath.trim() !== '') {
        javaExe = javaPath.trim().replace(/javaw\.exe$/i, 'java.exe').replace(/javaw$/i, 'java');
      }

      await new Promise((resolve, reject) => {
        const { spawn } = require('child_process');
        const child = spawn(javaExe, ['-jar', installerPath, '--installClient', gameRoot], {
          cwd: tempDir
        });

        child.stdout.on('data', (data) => {
          if (mainWindow) mainWindow.webContents.send('launch-logs', `[NEOFORGE] ${data.toString().trim()}`);
        });

        child.stderr.on('data', (data) => {
          if (mainWindow) mainWindow.webContents.send('launch-logs', `[NEOFORGE ERROR] ${data.toString().trim()}`);
        });

        child.on('close', (code) => {
          if (code === 0) {
            resolve();
          } else {
            reject(new Error(`Instalator NeoForge zakończył działanie z kodem błędu: ${code}`));
          }
        });
      });

      try {
        if (fs.existsSync(installerPath)) {
          fs.unlinkSync(installerPath);
        }
      } catch (e) {}

      const foldersAfter = fs.existsSync(versionsDir) ? fs.readdirSync(versionsDir) : [];
      const newFolders = foldersAfter.filter(f => !foldersBefore.includes(f));
      
      let finalVersionName = versionNameFallback;
      if (newFolders.length > 0) {
        finalVersionName = newFolders[0];
      } else {
        const matchStr = isOldNeo ? neoVersion.substring(9) : neoVersion;
        const matchedFolder = foldersAfter.find(f => f.toLowerCase().includes('neoforge') && f.includes(matchStr));
        if (matchedFolder) {
          finalVersionName = matchedFolder;
        }
      }

      if (mainWindow) mainWindow.webContents.send('launch-logs', `[LOADER] NeoForge został pomyślnie zainstalowany!`);
      return { success: true, versionId: finalVersionName };
    }

    throw new Error(`Nieznany typ silnika: ${loaderType}`);
  } catch (err) {
    if (mainWindow) mainWindow.webContents.send('launch-logs', `[LOADER OSTRZEŻENIE] Błąd podczas instalacji silnika: ${err.message}`);
    return { success: false, error: err.message };
  }
});


// ─── Helper: Maven coordinate → relative file path ───────────────────────────
function mavenToRelPath(name) {
  const parts = name.split(':');
  const group = parts[0].replace(/\./g, '/');
  const artifact = parts[1];
  const version = parts[2];
  const classifier = parts[3];
  const fileName = classifier
    ? `${artifact}-${version}-${classifier}.jar`
    : `${artifact}-${version}.jar`;
  return [group, artifact, version, fileName].join('/');
}

// ─── Helper: download file from URL ──────────────────────────────────────────
async function downloadFileTo(url, destPath) {
  const dir = path.dirname(destPath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} dla ${url}`);
  fs.writeFileSync(destPath, Buffer.from(await res.arrayBuffer()));
}

// ─── Universal Java Runtime Resolver ──────────────────────────────────────────
async function detectAndResolveJava(versionStr, gameRoot, preferredJavaPath, logFn = console.log) {
  let javaExe = preferredJavaPath?.trim() || '';
  if (javaExe && fs.existsSync(javaExe)) {
    logFn(`[JAVA] Używam Javy wskazanej w ustawieniach: ${javaExe}`);
    return javaExe;
  }

  const gamePath = gameRoot || path.join(app.getPath('appData'), '.minecraft');
  let requiredComponent = null;
  let requiredMajor = null;

  // 1. Sprawdź plik JSON wersji gry, aby odczytać wymagania javaVersion
  try {
    const versionJsonPath = path.join(gamePath, 'versions', versionStr, `${versionStr}.json`);
    if (fs.existsSync(versionJsonPath)) {
      const vData = JSON.parse(fs.readFileSync(versionJsonPath, 'utf8'));
      if (vData.javaVersion) {
        requiredComponent = vData.javaVersion.component;
        requiredMajor = vData.javaVersion.majorVersion;
      }
      if (!requiredComponent && vData.inheritsFrom) {
        const vanillaJsonPath = path.join(gamePath, 'versions', vData.inheritsFrom, `${vData.inheritsFrom}.json`);
        if (fs.existsSync(vanillaJsonPath)) {
          const vanData = JSON.parse(fs.readFileSync(vanillaJsonPath, 'utf8'));
          if (vanData.javaVersion) {
            requiredComponent = vanData.javaVersion.component;
            requiredMajor = vanData.javaVersion.majorVersion;
          }
        }
      }
    }
  } catch (e) {}

  // Heurystyka jeśli brak pliku JSON (np. wersje 26.x, 1.21.x itd.)
  if (!requiredMajor) {
    if (versionStr.startsWith('26.') || versionStr.includes('26w') || versionStr.startsWith('26-')) {
      requiredMajor = 25;
      requiredComponent = 'java-runtime-epsilon';
    } else if (versionStr.startsWith('1.21') || versionStr === '1.20.5' || versionStr === '1.20.6') {
      requiredMajor = 21;
      requiredComponent = 'java-runtime-delta';
    } else if (versionStr.startsWith('1.17') || versionStr.startsWith('1.18') || versionStr.startsWith('1.19') || versionStr.startsWith('1.20')) {
      requiredMajor = 17;
      requiredComponent = 'java-runtime-gamma';
    } else {
      requiredMajor = 8;
      requiredComponent = 'jre-legacy';
    }
  }

  const isWin = process.platform === 'win32';
  const binName = isWin ? 'javaw.exe' : 'java';
  const binAlt = isWin ? 'java.exe' : 'java';

  // 2. Szukaj w bundlowanych runtime'ach Mojang (.minecraft/runtime)
  const mcRuntimeBase = path.join(gamePath, 'runtime');
  const runtimeOrder = [];
  if (requiredComponent) runtimeOrder.push(requiredComponent);

  if (requiredMajor >= 25) {
    runtimeOrder.push('java-runtime-epsilon', 'java-runtime-delta', 'java-runtime-gamma');
  } else if (requiredMajor >= 21) {
    runtimeOrder.push('java-runtime-delta', 'java-runtime-gamma', 'java-runtime-beta');
  } else if (requiredMajor >= 17) {
    runtimeOrder.push('java-runtime-gamma', 'java-runtime-beta', 'java-runtime-delta');
  } else {
    runtimeOrder.push('jre-legacy', 'java-runtime-alpha', 'java-runtime-gamma');
  }

  const uniqueOrder = [...new Set(runtimeOrder)];

  for (const comp of uniqueOrder) {
    const candidatePaths = [
      path.join(mcRuntimeBase, comp, isWin ? 'windows' : 'linux', comp, 'bin', binName),
      path.join(mcRuntimeBase, comp, isWin ? 'windows-x64' : 'linux-x64', comp, 'bin', binName),
      path.join(mcRuntimeBase, comp, 'bin', binName),
      path.join(mcRuntimeBase, comp, isWin ? 'windows' : 'linux', comp, 'bin', binAlt),
      path.join(mcRuntimeBase, comp, 'bin', binAlt)
    ];

    for (const p of candidatePaths) {
      if (fs.existsSync(p)) {
        logFn(`[JAVA] Automatycznie dopasowano oficjalny Java Runtime: ${comp} dla Minecraft ${versionStr} (wymagana Java ${requiredMajor})`);
        return p;
      }
    }
  }

  // 3. Sprawdź inne znane ścieżki w systemie
  const extraPaths = isWin ? [
    'C:\\Program Files\\Eclipse Adoptium\\jdk-25\\bin\\javaw.exe',
    'C:\\Program Files\\Java\\jdk-25\\bin\\javaw.exe',
    'C:\\Program Files\\Microsoft\\jdk-25\\bin\\javaw.exe',
    'C:\\Users\\asdsa\\Desktop\\stormradar\\android-build-env\\jdk-17\\bin\\javaw.exe',
    'C:\\Program Files\\Eclipse Adoptium\\jdk-21.0.12.101-hotspot\\bin\\javaw.exe',
    'C:\\Program Files\\Eclipse Adoptium\\jdk-17\\bin\\javaw.exe'
  ] : [
    '/usr/lib/jvm/java-25-openjdk/bin/java',
    '/usr/lib/jvm/java-21-openjdk/bin/java',
    '/usr/lib/jvm/java-17-openjdk/bin/java',
    '/usr/bin/java'
  ];

  for (const ep of extraPaths) {
    if (fs.existsSync(ep)) {
      if (requiredMajor >= 25 && !ep.includes('25') && !ep.includes('epsilon')) continue;
      if (requiredMajor === 17 && (ep.includes('21') || ep.includes('25') || ep.includes('26'))) continue;

      logFn(`[JAVA] Znaleziono kompatybilną Javę w systemie: ${ep}`);
      return ep;
    }
  }

  // 3b. Sprawdź odizolowany folder Auto-Java w GG Launcher (.gglauncher/java/java-<major>)
  const managedJavaRoot = path.join(gamePath, '.gglauncher', 'java', `java-${requiredMajor}`);
  function findJavaBinary(dir) {
    if (!fs.existsSync(dir)) return null;
    const direct = path.join(dir, 'bin', binName);
    if (fs.existsSync(direct)) return direct;
    try {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) {
          const found = path.join(dir, entry.name, 'bin', binName);
          if (fs.existsSync(found)) return found;
          const foundAlt = path.join(dir, entry.name, 'bin', binAlt);
          if (fs.existsSync(foundAlt)) return foundAlt;
        }
      }
    } catch (e) {}
    return null;
  }

  const managedExisting = findJavaBinary(managedJavaRoot);
  if (managedExisting) {
    logFn(`[AUTO-JAVA] Znaleziono odizolowaną Javę ${requiredMajor} w GG Launcher: ${managedExisting}`);
    return managedExisting;
  }

  // 4. Auto-pobieranie Adoptium Temurin JRE (8 / 17 / 21) do osobnego folderu, bez konfliktów z systemem
  if ([8, 17, 21].includes(requiredMajor)) {
    try {
      const osTag = isWin ? 'windows' : (process.platform === 'darwin' ? 'mac' : 'linux');
      const archTag = process.arch === 'arm64' ? 'aarch64' : 'x64';
      const apiUrl = `https://api.adoptium.net/v3/binary/latest/${requiredMajor}/ga/${osTag}/${archTag}/jre/hotspot/normal/eclipse`;
      logFn(`[AUTO-JAVA] Brak Javy ${requiredMajor} — automatyczne pobieranie Adoptium Temurin ${requiredMajor} do osobnego folderu...`);
      fs.mkdirSync(managedJavaRoot, { recursive: true });
      const archivePath = path.join(managedJavaRoot, isWin ? `jre-${requiredMajor}.zip` : `jre-${requiredMajor}.tar.gz`);

      await downloadUpdateFile(apiUrl, archivePath, (pct) => {
        if (pct % 20 === 0) logFn(`[AUTO-JAVA] Pobieranie Javy ${requiredMajor}: ${pct}%`);
      });

      const { execFileSync } = require('child_process');
      if (isWin) {
        execFileSync('powershell', ['-NoProfile', '-Command', `Expand-Archive -Path '${archivePath.replace(/'/g, "''")}' -DestinationPath '${managedJavaRoot.replace(/'/g, "''")}' -Force`], { windowsHide: true });
      } else {
        execFileSync('tar', ['-xzf', archivePath, '-C', managedJavaRoot]);
      }
      try { fs.unlinkSync(archivePath); } catch (e) {}

      const extracted = findJavaBinary(managedJavaRoot);
      if (extracted) {
        logFn(`[AUTO-JAVA] Pomyślnie zainstalowano Javę ${requiredMajor} w: ${extracted}`);
        return extracted;
      }
    } catch (err) {
      logFn(`[AUTO-JAVA WARN] Nie udało się pobrać Javy ${requiredMajor}: ${err.message}. Użycie fallbacku.`);
    }
  }

  const defaultSys = isWin ? 'javaw' : 'java';
  logFn(`[JAVA] Używam domyślnej Javy systemowej '${defaultSys}'.`);
  return defaultSys;
}

// ─── FPS Boost JVM Flags & options.txt Optimizer ─────────────────────────────
function parseMemoryGB(memStr) {
  if (!memStr) return 4;
  const s = String(memStr).trim().toUpperCase();
  const num = parseFloat(s);
  if (isNaN(num)) return 4;
  if (s.endsWith('M')) return num / 1024;
  return num;
}

function getFpsBoostJvmArgs(maxMemory) {
  const ramGb = parseMemoryGB(maxMemory);
  const highMem = ramGb >= 12;
  const flags = [
    '-XX:+UseG1GC',
    '-XX:+ParallelRefProcEnabled',
    '-XX:MaxGCPauseMillis=200',
    '-XX:+UnlockExperimentalVMOptions',
    '-XX:+DisableExplicitGC',
    '-XX:G1NewSizePercent=' + (highMem ? '40' : '30'),
    '-XX:G1MaxNewSizePercent=' + (highMem ? '50' : '40'),
    '-XX:G1HeapRegionSize=' + (highMem ? '16M' : '8M'),
    '-XX:G1ReservePercent=' + (highMem ? '15' : '20'),
    '-XX:G1HeapWastePercent=5',
    '-XX:G1MixedGCCountTarget=4',
    '-XX:InitiatingHeapOccupancyPercent=' + (highMem ? '20' : '15'),
    '-XX:G1MixedGCLiveThresholdPercent=90',
    '-XX:G1RSetUpdatingPauseTimePercent=5',
    '-XX:SurvivorRatio=32',
    '-XX:+PerfDisableSharedMem',
    '-XX:MaxTenuringThreshold=1',
    '-Dusing.aikars.flags=https://mcflags.emc.gs',
    '-Daikars.new.flags=true'
  ];
  if (ramGb >= 2) {
    flags.push('-XX:+AlwaysPreTouch');
  }
  return flags;
}

function optimizeMinecraftOptions(gameRoot, logFn = () => {}) {
  const optionsPath = path.join(gameRoot, 'options.txt');
  const backupPath = path.join(gameRoot, 'options.txt.gg-backup');
  const optimized = {
    graphicsMode: '0',
    fancyGraphics: 'false',
    renderClouds: 'false',
    clouds: 'false',
    particles: '2',
    entityShadows: 'false',
    ao: '0',
    enableVsync: 'false',
    maxFps: '260',
    biomeBlendRadius: '0',
    mipmapLevels: '2',
    simulationDistance: '6'
  };

  if (!fs.existsSync(gameRoot)) fs.mkdirSync(gameRoot, { recursive: true });

  let lines = [];
  if (fs.existsSync(optionsPath)) {
    if (!fs.existsSync(backupPath)) {
      fs.copyFileSync(optionsPath, backupPath);
      logFn('[FPS BOOST] Utworzono kopię zapasową: options.txt.gg-backup');
    }
    lines = fs.readFileSync(optionsPath, 'utf8').split(/\r?\n/);
  }

  // Cap renderDistance at 8 only if it is currently higher than 10 (gives big FPS gain on weak GPUs)
  let currentRd = null;
  for (const line of lines) {
    if (line.startsWith('renderDistance:')) {
      currentRd = parseInt(line.split(':')[1], 10);
      break;
    }
  }
  if (currentRd !== null && !Number.isNaN(currentRd) && currentRd > 10) {
    optimized.renderDistance = '8';
  }

  const seen = new Set();
  const out = lines.map(line => {
    const colon = line.indexOf(':');
    if (colon === -1) return line;
    const key = line.slice(0, colon);
    if (Object.prototype.hasOwnProperty.call(optimized, key)) {
      seen.add(key);
      return `${key}:${optimized[key]}`;
    }
    return line;
  });

  for (const [k, v] of Object.entries(optimized)) {
    if (!seen.has(k)) {
      // Only add clouds/renderClouds/graphicsMode carefully; safe for all modern MC
      if (k === 'clouds') continue;
      out.push(`${k}:${v}`);
    }
  }

  fs.writeFileSync(optionsPath, out.join('\n'), 'utf8');
  logFn('[FPS BOOST] Zoptymalizowano ustawienia grafiki w options.txt (maxFps: 260, VSync OFF, particles: minimal, fast graphics).');
}

// ─── Custom modded launcher (Forge / NeoForge / Fabric) ─────────────────────
async function launchModded(opts) {
  const { version, username, uuid, maxMemory, minMemory, javaPath, width, height, fpsBoost, fpsOptimizeOptions } = opts;
  let { gameRoot } = opts;

  const log = (msg) => { if (mainWindow) mainWindow.webContents.send('launch-logs', msg); };
  const status = (msg) => { if (mainWindow) mainWindow.webContents.send('launch-status', msg); };

  // Auto-detect correct gameRoot: try provided dir, then default .minecraft
  const defaultMinecraft = path.join(app.getPath('appData'), '.minecraft');
  const candidateDirs = [];
  if (gameRoot && gameRoot.trim() !== '') candidateDirs.push(gameRoot.trim());
  candidateDirs.push(defaultMinecraft);

  // Find which directory actually contains this Forge version
  let resolvedRoot = null;
  for (const candidate of candidateDirs) {
    const check = path.join(candidate, 'versions', version, `${version}.json`);
    log(`[MOD] Szukam wersji w: ${check}`);
    if (fs.existsSync(check)) {
      resolvedRoot = candidate;
      log(`[MOD] Znaleziono profil w: ${candidate}`);
      break;
    }
  }

  if (!resolvedRoot) {
    // List available versions for debugging
    for (const candidate of candidateDirs) {
      const vDir = path.join(candidate, 'versions');
      if (fs.existsSync(vDir)) {
        const folders = fs.readdirSync(vDir);
        log(`[MOD DIAGNOZA] Dostępne wersje w ${candidate}: ${folders.join(', ') || '(brak)'}`);
      } else {
        log(`[MOD DIAGNOZA] Folder versions nie istnieje: ${vDir}`);
      }
    }
    throw new Error(
      `Nie znaleziono zainstalowanego loadera: ${version}\n` +
      `Sprawdzone katalogi: ${candidateDirs.join(', ')}\n` +
      `Upewnij się, że folder gry w Ustawieniach wskazuje na właściwy .minecraft`
    );
  }

  gameRoot = resolvedRoot;
  const versionsDir = path.join(gameRoot, 'versions');
  const librariesDir = path.join(gameRoot, 'libraries');
  const assetsDir    = path.join(gameRoot, 'assets');

  // 1. Load mod version JSON
  const modJsonPath = path.join(versionsDir, version, `${version}.json`);
  const modJson = JSON.parse(fs.readFileSync(modJsonPath, 'utf8'));
  log(`[MOD] Wczytano profil: ${modJson.id}`);
  log(`[MOD] Katalog gry: ${gameRoot}`);

  // 2. Fetch / load vanilla JSON (inheritsFrom)
  let vanillaJson = null;
  const baseVer = modJson.inheritsFrom;
  if (baseVer) {
    status(`Sprawdzanie Minecraft ${baseVer}...`);
    const vanillaJsonPath = path.join(versionsDir, baseVer, `${baseVer}.json`);
    if (!fs.existsSync(vanillaJsonPath)) {
      log(`[MOD] Pobieranie profilu Minecraft ${baseVer}...`);
      const mfRes = await fetch('https://launchermeta.mojang.com/mc/game/version_manifest.json');
      const mf = await mfRes.json();
      const vi = mf.versions.find(v => v.id === baseVer);
      if (!vi) throw new Error(`Nie znaleziono Minecraft ${baseVer} w manifeście Mojang.`);
      const vRes = await fetch(vi.url);
      const vData = await vRes.json();
      const vDir = path.join(versionsDir, baseVer);
      if (!fs.existsSync(vDir)) fs.mkdirSync(vDir, { recursive: true });
      fs.writeFileSync(vanillaJsonPath, JSON.stringify(vData, null, 2));
      vanillaJson = vData;
    } else {
      vanillaJson = JSON.parse(fs.readFileSync(vanillaJsonPath, 'utf8'));
    }
    log(`[MOD] Baza: Minecraft ${baseVer}`);
  }

  // 3. Merge vanilla + mod JSON
  const merged = vanillaJson ? { ...vanillaJson, ...modJson } : { ...modJson };
  if (vanillaJson) {
    merged.libraries = [...(vanillaJson.libraries || []), ...(modJson.libraries || [])];
    if (!modJson.assetIndex)     merged.assetIndex = vanillaJson.assetIndex;
    if (!modJson.assets)         merged.assets     = vanillaJson.assets;
    if (!modJson.downloads)      merged.downloads  = vanillaJson.downloads;
    if (vanillaJson.arguments && modJson.arguments) {
      merged.arguments = {
        game: [...(vanillaJson.arguments.game || []), ...(modJson.arguments.game || [])],
        jvm:  [...(vanillaJson.arguments.jvm  || []), ...(modJson.arguments.jvm  || [])]
      };
    } else if (vanillaJson.arguments) {
      merged.arguments = vanillaJson.arguments;
    }
  }

  // 4. Download vanilla client JAR
  let clientJarPath = '';
  if (baseVer) {
    clientJarPath = path.join(versionsDir, baseVer, `${baseVer}.jar`);
    if (!fs.existsSync(clientJarPath) && merged.downloads?.client?.url) {
      status(`Pobieranie Minecraft ${baseVer}.jar...`);
      log(`[MOD] Pobieranie ${baseVer}.jar...`);
      await downloadFileTo(merged.downloads.client.url, clientJarPath);
    }
  }

  // 5. Download libraries and build classpath
  status('Pobieranie bibliotek...');
  log('[MOD] Sprawdzanie bibliotek...');
  const classpath = [];
  const FORGE_MAVEN = 'https://maven.minecraftforge.net/';
  const MC_LIBS    = 'https://libraries.minecraft.net/';
  const NEO_MAVEN  = 'https://maven.neoforged.net/releases/';

  const currentOs = process.platform === 'win32' ? 'windows' : (process.platform === 'darwin' ? 'osx' : 'linux');
  const currentArch = process.arch === 'x64' ? 'x64' : (process.arch === 'ia32' ? 'x86' : process.arch);

  function ruleMatches(r, features) {
    if (r.os) {
      if (r.os.name && r.os.name !== currentOs) return false;
      if (r.os.arch) {
        if (r.os.arch === 'x86' && currentArch !== 'x86') return false;
        if (r.os.arch === 'x64' && currentArch !== 'x64') return false;
      }
      if (r.os.version) {
        try {
          const osRel = require('os').release();
          if (!new RegExp(r.os.version).test(osRel)) return false;
        } catch(e) {}
      }
    }
    if (r.features && features) {
      for (const [feat, val] of Object.entries(r.features)) {
        if (Boolean(features[feat]) !== Boolean(val)) return false;
      }
    }
    return true;
  }

  function evaluateRules(rules, features) {
    if (!rules || !Array.isArray(rules) || rules.length === 0) return true;
    let allowed = !rules.some(r => r.action === 'allow');
    for (const r of rules) {
      if (ruleMatches(r, features)) {
        allowed = (r.action === 'allow');
      }
    }
    return allowed;
  }

  for (const lib of (merged.libraries || [])) {
    // Check OS rules
    if (lib.rules && !evaluateRules(lib.rules)) continue;

    let libPath = '';
    let libUrl  = '';

    if (lib.downloads?.artifact) {
      const art = lib.downloads.artifact;
      libPath = path.join(librariesDir, art.path.replace(/\//g, path.sep));
      libUrl  = art.url;
    } else if (lib.name) {
      const rel = mavenToRelPath(lib.name);
      libPath = path.join(librariesDir, rel.replace(/\//g, path.sep));
      if (lib.url) {
        libUrl = lib.url.endsWith('/') ? lib.url + rel : lib.url + '/' + rel;
      } else {
        libUrl = MC_LIBS + rel;
      }
    }

    if (!libPath) continue;

    if (!fs.existsSync(libPath) && libUrl) {
      try {
        log(`[MOD] Pobieranie: ${path.basename(libPath)}`);
        await downloadFileTo(libUrl, libPath);
      } catch {
        // Try alternative Maven repos as fallback
        let downloaded = false;
        for (const base of [FORGE_MAVEN, NEO_MAVEN, MC_LIBS]) {
          if (lib.name) {
            try {
              const rel = mavenToRelPath(lib.name);
              await downloadFileTo(base + rel, libPath);
              downloaded = true;
              break;
            } catch { /* try next */ }
          }
        }
        if (!downloaded) {
          log(`[MOD WARN] Pominięto (brak): ${path.basename(libPath)}`);
          continue;
        }
      }
    }

    if (fs.existsSync(libPath) && libPath.endsWith('.jar')) {
      classpath.push(libPath);
    }
  }

  // Add client JAR last
  // For Forge and NeoForge, we must use the profile JAR (e.g. 1.19.2-forge-43.5.2.jar) on the classpath
  // rather than the vanilla JAR (1.19.2.jar). The profile JAR's filename matches the JVM ignoreList,
  // preventing it from being loaded as a duplicate Java module alongside the ModLauncher-managed 'minecraft' module.
  let classpathJarPath = clientJarPath;
  const isForgeOrNeo = version.toLowerCase().includes('forge') || version.toLowerCase().includes('neoforge');
  if (isForgeOrNeo && clientJarPath && fs.existsSync(clientJarPath)) {
    const customProfileJar = path.join(versionsDir, version, `${version}.jar`);
    if (fs.existsSync(customProfileJar)) {
      classpathJarPath = customProfileJar;
      log(`[MOD] Wykryto Forge/NeoForge. Używam profilowego JAR na classpath: ${path.basename(customProfileJar)}`);
    } else {
      try {
        fs.mkdirSync(path.dirname(customProfileJar), { recursive: true });
        fs.copyFileSync(clientJarPath, customProfileJar);
        classpathJarPath = customProfileJar;
        log(`[MOD] Utworzono kopię vanilla JAR dla profilu Forge/NeoForge: ${path.basename(customProfileJar)}`);
      } catch (err) {
        log(`[MOD OSTRZEŻENIE] Nie udało się utworzyć profilowego JAR, używam vanilla JAR: ${err.message}`);
      }
    }
  }

  if (classpathJarPath && fs.existsSync(classpathJarPath)) {
    classpath.push(classpathJarPath);
  }

  // 6. Download assets index
  if (merged.assetIndex?.url) {
    const idxDir  = path.join(assetsDir, 'indexes');
    const idxPath = path.join(idxDir, `${merged.assetIndex.id}.json`);
    if (!fs.existsSync(idxPath)) {
      status('Pobieranie indeksu zasobów...');
      log('[MOD] Pobieranie indeksu zasobów...');
      await downloadFileTo(merged.assetIndex.url, idxPath);
    }
    // Download missing asset objects (async, batched)
    const index   = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
    const objects = Object.values(index.objects || {});
    let missing   = 0;
    for (const obj of objects) {
      const h   = obj.hash;
      const sub = h.substring(0, 2);
      const dst = path.join(assetsDir, 'objects', sub, h);
      if (!fs.existsSync(dst)) missing++;
    }
    if (missing > 0) {
      log(`[MOD] Pobieranie ${missing} brakujących zasobów...`);
      status(`Pobieranie zasobów (${missing})...`);
      let done = 0;
      const BATCH = 20;
      for (let i = 0; i < objects.length; i += BATCH) {
        await Promise.all(objects.slice(i, i + BATCH).map(async obj => {
          const h   = obj.hash;
          const sub = h.substring(0, 2);
          const dst = path.join(assetsDir, 'objects', sub, h);
          if (!fs.existsSync(dst)) {
            try {
              await downloadFileTo(`https://resources.download.minecraft.net/${sub}/${h}`, dst);
              done++;
            } catch { /* skip broken asset */ }
          }
        }));
      }
      log(`[MOD] Pobrano ${done} zasobów.`);
    }
  }

  // 7. Build Java args
  const nativesDir = path.join(gameRoot, 'natives', baseVer || version);
  if (!fs.existsSync(nativesDir)) fs.mkdirSync(nativesDir, { recursive: true });
  const cpStr = classpath.join(';');

  // Format UUID with dashes
  let formattedUuid = uuid || '';
  if (formattedUuid && !formattedUuid.includes('-') && formattedUuid.length === 32) {
    formattedUuid = formattedUuid.replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/, '$1-$2-$3-$4-$5');
  }
  if (!formattedUuid) formattedUuid = require('crypto').randomUUID();

  const REPLACEMENTS = {
    '${auth_player_name}':    username || 'GG_Player',
    '${version_name}':        version,
    '${game_directory}':      gameRoot,
    '${assets_root}':         assetsDir,
    '${assets_index_name}':   merged.assetIndex?.id || baseVer || version,
    '${auth_uuid}':           formattedUuid,
    '${auth_access_token}':   'dummy_access_token',
    '${user_type}':           'mojang',
    '${version_type}':        'release',
    '${natives_directory}':   nativesDir,
    '${launcher_name}':       'GG-Launcher',
    '${launcher_version}':    '1.0.0',
    '${classpath}':           cpStr,
    '${user_properties}':     '{}',
    '${auth_session}':        'dummy_access_token',
    '${clientid}':            'dummy_client_id',
    '${auth_xuid}':           '0',
    '${resolution_width}':    String(width  || 1024),
    '${resolution_height}':   String(height || 768),
    '${library_directory}':   librariesDir,
    '${classpath_separator}': path.delimiter,
    '${primary_jar}':         clientJarPath,
    '${libraries_directory}': librariesDir,
  };

  const activeFeatures = {
    is_demo_user: false,
    has_custom_resolution: !!(width && height),
    has_quick_plays_support: false,
    is_quick_play_singleplayer: false,
    is_quick_play_multiplayer: false,
    is_quick_play_realms: false
  };

  function fillArg(a) {
    if (typeof a !== 'string') return a;
    let s = a;
    for (const [k, v] of Object.entries(REPLACEMENTS)) s = s.split(k).join(v);
    return s;
  }

  function processArgList(list) {
    const out = [];
    for (const a of (list || [])) {
      if (typeof a === 'string') {
        out.push(fillArg(a));
      } else if (a && typeof a === 'object') {
        if (!evaluateRules(a.rules, activeFeatures)) continue;
        // Handle BOTH "value" (standard Forge 1.20+) and "values" (Forge 1.19.x / TLauncher JSONs)
        const rawVals = (a.value !== undefined) ? a.value : a.values;
        if (rawVals !== undefined) {
          const vals = Array.isArray(rawVals) ? rawVals : [rawVals];
          vals.forEach(v => { if (v !== undefined) out.push(fillArg(String(v))); });
        }
      }
    }
    return out.filter(Boolean);
  }

  const jvmArgs  = processArgList(merged.arguments?.jvm);
  const gameArgs = merged.arguments?.game
    ? processArgList(merged.arguments.game)
    : (merged.minecraftArguments || '').split(' ').map(fillArg).filter(Boolean);

  // ─── CRITICAL FIX: Module-path vs Classpath conflict ─────────────────────
  // Forge bootstraplauncher requires securejarhandler/bootstraplauncher as
  // NAMED MODULES (on -p module path). If these JARs are also on classpath,
  // Java loads them as "unnamed module" and the named module can't be found.
  // Fix: extract JARs from -p and remove them from classpath.
  const modulePathSet = new Set();
  const pArgIdx = jvmArgs.indexOf('-p');
  if (pArgIdx !== -1 && jvmArgs[pArgIdx + 1]) {
    jvmArgs[pArgIdx + 1].split(path.delimiter).forEach(p => {
      const t = p.trim();
      if (t) {
        modulePathSet.add(path.resolve(t).toLowerCase());
      }
    });
    log(`[MOD] Wykryto ${modulePathSet.size} modułów Java w module-path (będą wykluczone z classpath).`);
  }

  // Rebuild filtered classpath without module-path JARs
  const filteredCp = classpath.filter(p => {
    if (!p) return false;
    return !modulePathSet.has(path.resolve(p).toLowerCase());
  });
  const filteredCpStr = filteredCp.join(path.delimiter);

  // Replace old full-classpath string with filtered classpath in jvmArgs
  const fixedJvmArgs = jvmArgs.map(a => (a === cpStr) ? filteredCpStr : a);

  // Ensure -cp is present for older JSON formats that omit it
  if (!fixedJvmArgs.some(a => a === '-cp' || a === '-classpath')) {
    fixedJvmArgs.push(`-Djava.library.path=${nativesDir}`, '-cp', filteredCpStr);
  }

  // Critical: --add-opens flags needed for Forge/NeoForge on Java 9+
  // Without these, bootstraplauncher crashes with InaccessibleObjectException
  const JAVA_OPENS = [
    '--add-opens', 'java.base/java.lang.invoke=ALL-UNNAMED',
    '--add-opens', 'java.base/java.lang.reflect=ALL-UNNAMED',
    '--add-opens', 'java.base/java.io=ALL-UNNAMED',
    '--add-opens', 'java.base/java.util=ALL-UNNAMED',
    '--add-opens', 'java.base/java.util.jar=ALL-UNNAMED',
    '--add-opens', 'java.base/sun.nio.ch=ALL-UNNAMED',
    '--add-opens', 'java.base/java.lang=ALL-UNNAMED',
    '--add-opens', 'java.base/java.net=ALL-UNNAMED',
    '--add-opens', 'java.base/sun.nio.fs=ALL-UNNAMED',
    '--add-opens', 'java.base/java.nio.file=ALL-UNNAMED',
  ];

  const fpsArgs = [];
  if (fpsBoost) {
    const existingSet = new Set(fixedJvmArgs.map(a => String(a).split('=')[0]));
    for (const flag of getFpsBoostJvmArgs(maxMemory)) {
      const flagKey = flag.split('=')[0];
      if (!existingSet.has(flagKey)) fpsArgs.push(flag);
    }
    log(`[FPS BOOST] Aktywowano ${fpsArgs.length} zoptymalizowanych flag JVM (G1GC / Aikar tuning).`);
  }
  if (fpsOptimizeOptions) {
    try { optimizeMinecraftOptions(gameRoot, log); } catch (e) { log(`[FPS BOOST WARN] ${e.message}`); }
  }

  const fullArgs = [
    `-Xmx${maxMemory || '4G'}`,
    `-Xms${minMemory || '1G'}`,
    ...fpsArgs,
    ...JAVA_OPENS,
    ...fixedJvmArgs,
    merged.mainClass,
    ...gameArgs
  ];

  // 8. Auto-detect correct Java runtime based on Minecraft version requirements
  const javaExe = await detectAndResolveJava(version, gameRoot, javaPath, log);

  status('Uruchamianie Minecraft...');
  log(`[MOD] Klasa główna: ${merged.mainClass}`);
  log(`[MOD] Java: ${javaExe}`);
  log(`[MOD] Uruchamianie...`);

  const { spawn } = require('child_process');
  const child = spawn(javaExe, fullArgs, { cwd: gameRoot });

  child.stdout.on('data', d => log(d.toString().trim()));
  child.stderr.on('data', d => log(d.toString().trim()));
  child.on('close', code => {
    if (opts.isModpack) {
      const modsDir = path.join(gameRoot, 'mods');
      if (fs.existsSync(modsDir)) {
        log('[SYSTEM] Czyszczenie modów po zamknięciu modpacka (zero śladów)...');
        const files = fs.readdirSync(modsDir);
        for (const file of files) {
          if (file.endsWith('.jar') && !file.includes('GG_AI_Mod')) {
            try { fs.unlinkSync(path.join(modsDir, file)); } catch(e) {}
          }
        }
      }
    }
    if (mainWindow) mainWindow.webContents.send('launch-finished', { code });
  });
  child.on('error', err => {
    if (mainWindow) mainWindow.webContents.send('launch-error',
      `Nie można uruchomić Java: ${err.message}. Sprawdź ścieżkę Java w Ustawieniach.`);
  });

  return { success: true };
}

// ─── Launch Minecraft Game ────────────────────────────────────────────────────
ipcMain.handle('launch-game', async (event, options) => {
  try {
    const {
      username, uuid, version, maxMemory, minMemory,
      gameDirectory, javaPath, width, height
    } = options;

    const gameRoot = gameDirectory || path.join(app.getPath('appData'), '.minecraft');
    if (!fs.existsSync(gameRoot)) fs.mkdirSync(gameRoot, { recursive: true });

    const versionStr = version || '1.20.1';
    const isModded = (
      versionStr.startsWith('fabric-loader-') ||
      versionStr.startsWith('quilt-loader-') ||
      versionStr.startsWith('gg-loader-') ||
      versionStr.toLowerCase().includes('forge') ||
      versionStr.toLowerCase().includes('neoforge')
    );

    if (isModded) {
      if (mainWindow) mainWindow.webContents.send('launch-logs', `[SYSTEM] Uruchamianie modowanej wersji przez dedykowany launchModded: ${versionStr}`);
      return await launchModded({
        version: versionStr,
        username,
        uuid,
        maxMemory,
        minMemory,
        gameRoot,
        javaPath,
        width,
        height,
        isModpack: options.isModpack,
        fpsBoost: !!options.fpsBoost,
        fpsOptimizeOptions: !!options.fpsOptimizeOptions
      });
    }


    let baseVersion = versionStr;
    const match = versionStr.match(/(?:1\.\d+(\.\d+)?|\d+\.\d+(\.\d+)?|\d+w\d+[a-z]?)/);
    if (match) {
      baseVersion = match[0];
    }

    const launcher = new Client();

    let formattedUuid = uuid;
    if (formattedUuid && !formattedUuid.includes('-') && formattedUuid.length === 32) {
      formattedUuid = formattedUuid.replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/, '$1-$2-$3-$4-$5');
    }
    const userUuid = formattedUuid || crypto.randomUUID();

    const authSession = {
      access_token: 'dummy_access_token',
      client_token: 'dummy_client_token',
      uuid: userUuid,
      name: username || 'GG_Player',
      user_properties: '{}',
      meta: { type: 'mojang' }
    };

    const isSnapshot = baseVersion.includes('snapshot') || baseVersion.includes('-rc') || baseVersion.includes('-pre') || /\d+w\d+/.test(baseVersion);
    const opts = {
      authorization: authSession,
      root: gameRoot,
      version: { number: baseVersion, type: isSnapshot ? 'snapshot' : 'release' },
      memory: { max: maxMemory || '4G', min: minMemory || '2G' }
    };

    if (options.fpsBoost) {
      opts.customArgs = getFpsBoostJvmArgs(maxMemory || '4G');
      if (mainWindow) mainWindow.webContents.send('launch-logs', `[FPS BOOST] Aktywowano ${opts.customArgs.length} zoptymalizowanych flag JVM (G1GC / Aikar tuning).`);
    }
    if (options.fpsOptimizeOptions) {
      try {
        optimizeMinecraftOptions(gameRoot, (msg) => {
          if (mainWindow) mainWindow.webContents.send('launch-logs', msg);
        });
      } catch (e) {
        if (mainWindow) mainWindow.webContents.send('launch-logs', `[FPS BOOST WARN] ${e.message}`);
      }
    }
    
    if (isModded) {
      opts.version.custom = versionStr;
      if (mainWindow) mainWindow.webContents.send('launch-logs', `[SYSTEM] Uruchamianie modowanej wersji przez MCLC: ${versionStr}`);
    }

    const finalJavaPath = await detectAndResolveJava(baseVersion, gameRoot, javaPath, (msg) => {
      if (mainWindow) mainWindow.webContents.send('launch-logs', msg);
    });
    opts.javaPath = finalJavaPath;

    if (width && height) opts.window = { width: parseInt(width), height: parseInt(height) };

    launcher.on('debug',           e => { if (mainWindow) mainWindow.webContents.send('launch-logs', `[DEBUG] ${e}`); });
    launcher.on('data',            e => { if (mainWindow) mainWindow.webContents.send('launch-logs', e); });
    launcher.on('download-status', e => {
      if (mainWindow) {
        mainWindow.webContents.send('launch-status', `Downloading: ${e.type}`);
        mainWindow.webContents.send('launch-progress', e);
      }
    });
    launcher.on('progress', e => { if (mainWindow) mainWindow.webContents.send('launch-progress', e); });
    launcher.on('close',   e => {
      if (options.isModpack) {
        const modsDir = path.join(gameRoot, 'mods');
        if (fs.existsSync(modsDir)) {
          if (mainWindow) mainWindow.webContents.send('launch-logs', '[SYSTEM] Czyszczenie modów po zamknięciu modpacka w tle (zero śladów)...');
          setTimeout(() => {
            try {
              const files = fs.readdirSync(modsDir);
              for (const file of files) {
                if (file.endsWith('.jar') && !file.includes('GG_AI_Mod')) {
                  try { fs.unlinkSync(path.join(modsDir, file)); } catch(err) {}
                }
              }
            } catch(e) {}
          }, 3000);
        }
      }
      if (mainWindow) mainWindow.webContents.send('launch-finished', { code: e }); 
    });

    launcher.launch(opts).catch(err => {
      if (mainWindow) mainWindow.webContents.send('launch-error', err.message);
    });

    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// ═══════════════════════════════════════ MODPACK IMPORT / EXPORT (.mrpack / .zip) ═══════════════════════════════════════

function hashBuffer(buf, algo) {
  return crypto.createHash(algo).update(buf).digest('hex');
}

function sanitizeFileName(name) {
  return String(name || 'GG_Modpack').replace(/[<>:"/\\|?*\x00-\x1F]+/g, '_').trim() || 'GG_Modpack';
}

function detectLoaderFromModrinthDeps(deps) {
  if (!deps || typeof deps !== 'object') return 'Fabric';
  if (deps['neoforge']) return 'NeoForge';
  if (deps['forge']) return 'Forge';
  if (deps['fabric-loader'] || deps['quilt-loader']) return 'Fabric';
  return 'Vanilla';
}

function loaderToModrinthDepKey(loader) {
  const l = String(loader || '').toLowerCase();
  if (l === 'neoforge') return 'neoforge';
  if (l === 'forge') return 'forge';
  if (l === 'fabric') return 'fabric-loader';
  return null;
}

ipcMain.handle('export-modpack', async (event, options) => {
  try {
    const { modpack, gameDirectory } = options || {};
    if (!modpack || !modpack.name) {
      return { success: false, error: 'Brak danych modpacka do eksportu.' };
    }

    const safeName = sanitizeFileName(modpack.name);
    const saveRes = await dialog.showSaveDialog(mainWindow, {
      title: 'Eksportuj paczkę modów',
      defaultPath: `${safeName}.mrpack`,
      filters: [
        { name: 'Modrinth Modpack (*.mrpack)', extensions: ['mrpack'] },
        { name: 'Archiwum ZIP (*.zip)', extensions: ['zip'] }
      ]
    });

    if (saveRes.canceled || !saveRes.filePath) {
      return { success: false, canceled: true };
    }

    const destPath = saveRes.filePath;
    const isMrpack = destPath.toLowerCase().endsWith('.mrpack');
    const gameRoot = gameDirectory || path.join(app.getPath('appData'), '.minecraft');
    const modsDir = path.join(gameRoot, 'mods');

    const AdmZip = require('adm-zip');
    const zip = new AdmZip();

    const mods = Array.isArray(modpack.mods) ? modpack.mods : [];
    const ggManifest = {
      format: 'gg-launcher-modpack',
      formatVersion: 1,
      name: modpack.name,
      loader: modpack.loader || 'Fabric',
      version: modpack.version || '1.20.1',
      exportedAt: new Date().toISOString(),
      mods: mods.map(m => ({
        id: m.id || '',
        name: m.name || m.filename || 'Mod',
        icon: m.icon || '',
        url: m.url || '',
        filename: m.filename || '',
        sha1: m.sha1 || '',
        sha512: m.sha512 || '',
        localOnly: !!m.localOnly
      }))
    };

    zip.addFile('gg-modpack.json', Buffer.from(JSON.stringify(ggManifest, null, 2), 'utf8'));

    const mrpackFiles = [];
    let bundledJars = 0;

    for (const mod of mods) {
      if (!mod || !mod.filename) continue;
      const safeModFile = path.basename(mod.filename);
      const localJarPath = path.join(modsDir, safeModFile);
      let sha1 = mod.sha1 || '';
      let sha512 = mod.sha512 || '';
      let fileSize = 0;

      if (fs.existsSync(localJarPath)) {
        const buf = fs.readFileSync(localJarPath);
        fileSize = buf.length;
        sha1 = hashBuffer(buf, 'sha1');
        sha512 = hashBuffer(buf, 'sha512');

        if (!isMrpack || mod.localOnly || !mod.url) {
          const jarEntryPath = isMrpack ? `overrides/mods/${safeModFile}` : `mods/${safeModFile}`;
          zip.addFile(jarEntryPath, buf);
          bundledJars++;
        }
      }

      if (mod.url && !mod.localOnly) {
        mrpackFiles.push({
          path: `mods/${safeModFile}`,
          hashes: {
            sha1: sha1 || '0000000000000000000000000000000000000000',
            sha512: sha512 || '00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000'
          },
          env: { client: 'required', server: 'required' },
          downloads: [mod.url],
          fileSize: fileSize
        });
      }
    }

    if (isMrpack) {
      const deps = { minecraft: modpack.version || '1.20.1' };
      const depKey = loaderToModrinthDepKey(modpack.loader);
      if (depKey) deps[depKey] = '*';

      const mrpackIndex = {
        formatVersion: 1,
        game: 'minecraft',
        versionId: '1.0.0',
        name: modpack.name,
        summary: `Wyeksportowano z GG Launcher (${modpack.loader || 'Fabric'} ${modpack.version || '1.20.1'})`,
        files: mrpackFiles,
        dependencies: deps
      };
      zip.addFile('modrinth.index.json', Buffer.from(JSON.stringify(mrpackIndex, null, 2), 'utf8'));
    }

    zip.writeZip(destPath);
    return {
      success: true,
      filePath: destPath,
      format: isMrpack ? 'mrpack' : 'zip',
      modCount: mods.length,
      bundledJars
    };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('import-modpack', async (event, options) => {
  try {
    const { gameDirectory } = options || {};
    const openRes = await dialog.showOpenDialog(mainWindow, {
      title: 'Importuj paczkę modów (.mrpack / .zip)',
      properties: ['openFile'],
      filters: [
        { name: 'Paczki modów (*.mrpack, *.zip)', extensions: ['mrpack', 'zip'] }
      ]
    });

    if (openRes.canceled || !openRes.filePaths || openRes.filePaths.length === 0) {
      return { success: false, canceled: true };
    }

    const archivePath = openRes.filePaths[0];
    const baseName = path.basename(archivePath, path.extname(archivePath));
    const gameRoot = gameDirectory || path.join(app.getPath('appData'), '.minecraft');
    const modsDir = path.join(gameRoot, 'mods');

    const AdmZip = require('adm-zip');
    const zip = new AdmZip(archivePath);
    const entries = zip.getEntries();

    const findEntry = (name) => entries.find(e => e.entryName.replace(/\\/g, '/').toLowerCase() === name.toLowerCase());
    const ggEntry = findEntry('gg-modpack.json');
    const mrEntry = findEntry('modrinth.index.json');

    let modpack = {
      id: `mp-${Date.now()}`,
      name: baseName,
      loader: 'Fabric',
      version: '1.20.1',
      mods: []
    };

    if (ggEntry) {
      const data = JSON.parse(ggEntry.getData().toString('utf8'));
      modpack.name = data.name || baseName;
      modpack.loader = data.loader || 'Fabric';
      modpack.version = data.version || '1.20.1';
      modpack.mods = Array.isArray(data.mods) ? data.mods.filter(m => m && (m.url || m.filename)) : [];
    } else if (mrEntry) {
      const idx = JSON.parse(mrEntry.getData().toString('utf8'));
      modpack.name = idx.name || baseName;
      modpack.version = (idx.dependencies && idx.dependencies.minecraft) || '1.20.1';
      modpack.loader = detectLoaderFromModrinthDeps(idx.dependencies);
      modpack.mods = (Array.isArray(idx.files) ? idx.files : [])
        .filter(f => f && f.path && f.path.toLowerCase().endsWith('.jar') && Array.isArray(f.downloads) && f.downloads.length > 0)
        .map((f, i) => {
          const fname = path.basename(f.path.replace(/\\/g, '/'));
          return {
            id: `mr-${Date.now()}-${i}`,
            name: fname.replace(/\.jar$/i, ''),
            icon: '',
            url: f.downloads[0],
            filename: fname,
            sha1: (f.hashes && f.hashes.sha1) || '',
            sha512: (f.hashes && f.hashes.sha512) || ''
          };
        });
    }

    // Extract bundled .jar overrides (from overrides/mods/ or mods/ or root)
    let extractedJars = 0;
    const knownFilenames = new Set(modpack.mods.map(m => (m.filename || '').toLowerCase()));
    for (const entry of entries) {
      if (entry.isDirectory) continue;
      const normalized = entry.entryName.replace(/\\/g, '/');
      const lower = normalized.toLowerCase();
      const isJar = lower.endsWith('.jar');
      const inMods = lower.startsWith('overrides/mods/') || lower.startsWith('mods/') || (!ggEntry && !mrEntry && !normalized.includes('/'));
      if (isJar && inMods) {
        if (!fs.existsSync(modsDir)) fs.mkdirSync(modsDir, { recursive: true });
        const jarName = path.basename(normalized);
        fs.writeFileSync(path.join(modsDir, jarName), entry.getData());
        extractedJars++;
        if (!knownFilenames.has(jarName.toLowerCase())) {
          modpack.mods.push({
            id: `local-${Date.now()}-${extractedJars}`,
            name: jarName.replace(/\.jar$/i, ''),
            icon: '',
            url: '',
            filename: jarName,
            localOnly: true
          });
          knownFilenames.add(jarName.toLowerCase());
        }
      }
    }

    return {
      success: true,
      modpack,
      extractedJars,
      sourcePath: archivePath
    };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// ═══════════════════════════════════════ FPS BOOST & LOW-RESOURCE HELPERS ═══════════════════════════════════════

ipcMain.handle('restore-mc-options', async (event, options) => {
  try {
    const { gameDirectory } = options || {};
    const gameRoot = gameDirectory || path.join(app.getPath('appData'), '.minecraft');
    const optionsPath = path.join(gameRoot, 'options.txt');
    const backupPath = path.join(gameRoot, 'options.txt.gg-backup');
    if (!fs.existsSync(backupPath)) {
      return { success: false, error: 'Brak kopii zapasowej options.txt.gg-backup.' };
    }
    fs.copyFileSync(backupPath, optionsPath);
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('install-fps-mods', async (event, options) => {
  try {
    const { gameDirectory, gameVersion, loaderType } = options || {};
    const gameRoot = gameDirectory || path.join(app.getPath('appData'), '.minecraft');
    const modsDir = path.join(gameRoot, 'mods');
    let loader = String(loaderType || 'Fabric').toLowerCase();
    if (loader === 'ggloader' || loader === 'gg loader') loader = 'fabric';
    const mcVer = String(gameVersion || '1.20.1').trim();

    if (loader === 'vanilla') {
      return { success: false, error: 'Wybierz silnik Fabric, Quilt, GG Loader, Forge lub NeoForge, aby zainstalować mody FPS.' };
    }

    if (!fs.existsSync(modsDir)) fs.mkdirSync(modsDir, { recursive: true });

    const slugs = (loader === 'fabric' || loader === 'quilt')
      ? ['sodium', 'lithium', 'ferrite-core', 'immediatelyfast', 'entityculling']
      : loader === 'neoforge'
        ? ['sodium', 'embeddium', 'lithium', 'ferrite-core', 'immediatelyfast', 'entityculling']
        : ['embeddium', 'rubidium', 'ferrite-core', 'immediatelyfast', 'entityculling', 'modernfix'];

    const installed = [];
    const alreadyPresent = [];
    const skipped = [];
    const existingFiles = fs.readdirSync(modsDir).map(f => f.toLowerCase());

    for (const slug of slugs) {
      // Skip embeddium if sodium already installed (NeoForge) and rubidium if embeddium already installed (Forge)
      if (slug === 'embeddium' && installed.concat(alreadyPresent).some(x => x.toLowerCase().includes('sodium'))) continue;
      if (slug === 'rubidium' && installed.concat(alreadyPresent).some(x => x.toLowerCase().includes('embeddium'))) continue;
      try {
        const apiUrl = `https://api.modrinth.com/v2/project/${slug}/version?game_versions=${encodeURIComponent(JSON.stringify([mcVer]))}&loaders=${encodeURIComponent(JSON.stringify([loader]))}`;
        const res = await fetch(apiUrl, { headers: { 'User-Agent': 'Antigravity/GG-Launcher/1.0.4 (contact@ggnetwork.pl)' } });
        if (!res.ok) { skipped.push(`${slug} (brak)`); continue; }
        const versions = await res.json();
        if (!Array.isArray(versions) || versions.length === 0) { skipped.push(`${slug} (brak dla ${mcVer})`); continue; }

        // Prefer release versions over beta/alpha when available
        const preferred = versions.find(v => v.version_type === 'release') || versions[0];
        const file = preferred.files.find(f => f.primary) || preferred.files[0];
        if (!file || !file.url || !file.filename) { skipped.push(`${slug} (brak pliku)`); continue; }

        const safeName = path.basename(file.filename);
        const dest = path.join(modsDir, safeName);
        if (fs.existsSync(dest) || existingFiles.includes(safeName.toLowerCase())) {
          alreadyPresent.push(safeName);
          continue;
        }
        const dlRes = await fetch(file.url, { headers: { 'User-Agent': 'Antigravity/GG-Launcher/1.0.4 (contact@ggnetwork.pl)' } });
        if (!dlRes.ok) { skipped.push(`${slug} (HTTP ${dlRes.status})`); continue; }
        fs.writeFileSync(dest, Buffer.from(await dlRes.arrayBuffer()));
        existingFiles.push(safeName.toLowerCase());
        installed.push(safeName);
      } catch (e) {
        skipped.push(`${slug} (${e.message})`);
      }
    }

    const allOk = installed.concat(alreadyPresent);
    if (allOk.length === 0) {
      return { success: false, error: `Nie znaleziono kompatybilnych modów FPS dla Minecraft ${mcVer} (${loader}). Pominięte: ${skipped.join(', ')}` };
    }

    return { success: true, installed: allOk, newlyInstalled: installed, skipped };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('set-game-running-state', async (event, options) => {
  const { running, hideOnLaunch } = options || {};
  if (!mainWindow || mainWindow.isDestroyed()) return { success: false };
  try {
    if (running) {
      mainWindow.webContents.setBackgroundThrottling(true);
      if (hideOnLaunch) {
        mainWindow.minimize();
      }
    } else {
      if (hideOnLaunch && mainWindow.isMinimized()) {
        mainWindow.restore();
        mainWindow.focus();
      }
    }
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Helper to check for updates on GitHub Releases
async function checkForUpdates() {
  try {
    const pkg = require('./package.json');
    const owner = (devConfig && devConfig.github && devConfig.github.owner) || (pkg.updateConfig && pkg.updateConfig.owner) || 'ItzzSigma03';
    const repo = (devConfig && devConfig.github && devConfig.github.repo) || (pkg.updateConfig && pkg.updateConfig.repo) || 'gg-launcher';
    
    const url = `https://api.github.com/repos/${owner}/${repo}/releases/latest`;
    const headers = { 'User-Agent': 'GG-Launcher-Updater' };
    
    // Use dev token if available to prevent API rate limits
    if (devConfig && devConfig.github && devConfig.github.token) {
      headers['Authorization'] = `token ${devConfig.github.token}`;
    }

    const res = await fetch(url, { headers });
    if (!res.ok) {
      return null;
    }

    const release = await res.json();
    if (!release || !release.tag_name) return null;

    const latestVersion = release.tag_name.replace(/^v/, '');
    const currentVersion = pkg.version;

    // Compare versions
    if (isNewerVersion(latestVersion, currentVersion)) {
      const asset = release.assets.find(a => a.name.endsWith('.exe'));
      if (asset) {
        return {
          version: latestVersion,
          downloadUrl: asset.browser_download_url
        };
      }
    }
  } catch (err) {
    console.error('Błąd sprawdzania aktualizacji:', err);
  }
  return null;
}

// Compare versions like "1.0.1" > "1.0.0"
function isNewerVersion(latest, current) {
  const l = latest.split('.').map(Number);
  const c = current.split('.').map(Number);
  for (let i = 0; i < Math.max(l.length, c.length); i++) {
    const lVal = l[i] || 0;
    const cVal = c[i] || 0;
    if (lVal > cVal) return true;
    if (lVal < cVal) return false;
  }
  return false;
}

// Stream download helper with progress percentage
function downloadUpdateFile(url, dest, onProgress) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'GG-Launcher-Updater' } }, (res) => {
      if (res.statusCode === 302 || res.statusCode === 301) {
        downloadUpdateFile(res.headers.location, dest, onProgress).then(resolve).catch(reject);
        return;
      }
      if (res.statusCode !== 200) {
        reject(new Error(`Serwer zwrócił status ${res.statusCode}`));
        return;
      }

      const totalBytes = parseInt(res.headers['content-length'], 10) || 0;
      let downloadedBytes = 0;
      const fileStream = fs.createWriteStream(dest);

      res.on('data', (chunk) => {
        downloadedBytes += chunk.length;
        fileStream.write(chunk);
        if (totalBytes > 0) {
          const percent = Math.round((downloadedBytes / totalBytes) * 100);
          onProgress(percent);
        }
      });

      res.on('end', () => {
        fileStream.end();
        resolve();
      });

      res.on('error', (err) => {
        fileStream.close();
        fs.unlink(dest, () => {});
        reject(err);
      });
    }).on('error', reject);
  });
}

// IPC check if current launcher installation runs in developer mode
ipcMain.handle('is-developer', () => {
  return !!(devConfig && devConfig.isDeveloper);
});

// IPC get developer configuration
ipcMain.handle('get-dev-config', () => {
  const pkg = require('./package.json');
  const token = devConfig?.github?.token || '';
  return {
    isDeveloper: !!(devConfig && devConfig.isDeveloper),
    owner: (devConfig && devConfig.github && devConfig.github.owner) || pkg.updateConfig?.owner || 'gabrysrojewski75-lab',
    repo: (devConfig && devConfig.github && devConfig.github.repo) || pkg.updateConfig?.repo || 'GG-Launcher',
    hasToken: !!token,
    tokenPreview: token ? (token.substring(0, 8) + '...' + token.slice(-4)) : ''
  };
});

// IPC test GitHub token
ipcMain.handle('test-github-token', async (event, tokenToTest) => {
  try {
    const t = tokenToTest ? tokenToTest.trim() : (devConfig?.github?.token || '');
    if (!t) return { success: false, error: 'Brak tokenu. Wklej token w polu i kliknij Zapisz.' };

    const res = await fetch('https://api.github.com/user', {
      headers: {
        'Authorization': `token ${t}`,
        'User-Agent': 'GG-Launcher-Developer'
      }
    });

    if (!res.ok) {
      if (res.status === 401) {
        return { success: false, error: 'Nieprawidłowy lub wygasły token (401 Bad credentials). Wygeneruj nowy Personal Access Token (classic) z uprawnieniem "repo".' };
      }
      const errText = await res.text();
      return { success: false, error: `Błąd GitHub API (${res.status}): ${errText}` };
    }

    const userData = await res.json();
    return {
      success: true,
      user: userData.login,
      name: userData.name || userData.login,
      scopes: res.headers.get('x-oauth-scopes') || 'repo'
    };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// IPC save developer GitHub token
ipcMain.handle('save-dev-token', async (event, newToken) => {
  try {
    if (!devConfig) devConfig = { isDeveloper: true, github: {} };
    if (!devConfig.github) devConfig.github = {};
    const cleanToken = (newToken || '').trim();
    devConfig.github.token = cleanToken;
    if (!devConfig.github.owner) devConfig.github.owner = 'gabrysrojewski75-lab';
    if (!devConfig.github.repo) devConfig.github.repo = 'GG-Launcher';
    devConfig.isDeveloper = true;
    devConfig.projectDir = getProjectRoot();

    const targets = [
      devConfigPath,
      path.join(app.getPath('userData'), 'update_config.json'),
      'C:\\Users\\asdsa\\Desktop\\GG Launcher\\update_config.json'
    ];
    for (const t of targets) {
      try {
        const dir = path.dirname(t);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(t, JSON.stringify(devConfig, null, 2), 'utf8');
      } catch (e) {}
    }

    const projectRoot = getProjectRoot();
    if (cleanToken && projectRoot) {
      exec(`git remote set-url origin https://${cleanToken}@github.com/${devConfig.github.owner}/${devConfig.github.repo}.git`, { cwd: projectRoot }, () => {});
    }
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// IPC developer action to compile, upload and release update
ipcMain.handle('release-update', async (event) => {
  try {
    const projectRoot = getProjectRoot();
    if (!projectRoot || !fs.existsSync(projectRoot)) {
      throw new Error(`Nie odnaleziono katalogu źródłowego projektu GG Launcher na dysku (oczekiwano: C:\\Users\\asdsa\\Desktop\\GG Launcher).`);
    }

    const pkgPath = path.join(projectRoot, 'package.json');
    if (!fs.existsSync(pkgPath)) {
      throw new Error(`Brak pliku package.json w katalogu: ${projectRoot}`);
    }
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    
    const owner = (devConfig && devConfig.github && devConfig.github.owner) || (pkg.updateConfig && pkg.updateConfig.owner);
    const repo = (devConfig && devConfig.github && devConfig.github.repo) || (pkg.updateConfig && pkg.updateConfig.repo);
    const token = devConfig && devConfig.github && devConfig.github.token;

    if (!owner || !repo || !token || owner.includes('TWÓJ_') || token.includes('TWÓJ_')) {
      throw new Error('Skonfiguruj poprawnie token GitHub w Panelu Dewelopera!');
    }

    if (mainWindow) {
      mainWindow.webContents.send('release-status', `[1/5] Weryfikacja tokenu GitHub...`);
    }

    // 0. Sprawdzenie poprawności tokenu przed kompilacją
    const testRes = await fetch('https://api.github.com/user', {
      headers: {
        'Authorization': `token ${token}`,
        'User-Agent': 'GG-Launcher-Developer'
      }
    });

    if (!testRes.ok) {
      if (testRes.status === 401) {
        throw new Error('Twój token GitHub jest nieprawidłowy lub wygasł (401 Bad credentials). Wklej aktualny token z uprawnieniem "repo" w Panelu Dewelopera powyżej.');
      }
      throw new Error(`Błąd autoryzacji GitHub API (${testRes.status}): ${testRes.statusText}`);
    }

    const userData = await testRes.json();
    if (mainWindow) {
      mainWindow.webContents.send('release-status', `[1/5] Token zweryfikowany pomyślnie (zalogowano jako @${userData.login}).`);
    }

    // 1. Podbicie wersji w package.json
    const oldVersion = pkg.version;
    const parts = oldVersion.split('.');
    parts[2] = parseInt(parts[2], 10) + 1; // Increment patch
    const newVersion = parts.join('.');
    pkg.version = newVersion;
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2), 'utf8');

    if (mainWindow) {
      mainWindow.webContents.send('release-status', `[2/5] Podbito wersję z v${oldVersion} do v${newVersion}...`);
    }

    // 2. Kompilacja za pomocą electron-builder (w folderze projektu źródłowego)
    if (mainWindow) {
      mainWindow.webContents.send('release-status', `[3/5] Kompilowanie instalatora (katalog: ${projectRoot})...`);
    }

    await new Promise((resolve, reject) => {
      const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
      const child = spawn(npmCmd, ['run', 'dist'], {
        cwd: projectRoot,
        shell: true,
        env: process.env
      });

      child.stdout.on('data', (d) => {
        const text = d.toString().trim();
        if (text && mainWindow) mainWindow.webContents.send('release-status', text);
      });
      child.stderr.on('data', (d) => {
        const text = d.toString().trim();
        if (text && mainWindow) mainWindow.webContents.send('release-status', text);
      });

      child.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(`Kompilacja zakończyła się kodem błędu: ${code}`));
      });

      child.on('error', (err) => {
        reject(new Error(`Błąd uruchomienia npm: ${err.message}`));
      });
    });

    const distDir = path.join(projectRoot, 'dist');
    const installerFile = `gg-launcher Setup ${newVersion}.exe`;
    const installerPath = path.join(distDir, installerFile);
    const portableFile = `gg-launcher ${newVersion}.exe`;
    const portablePath = path.join(distDir, portableFile);
    const linuxFile = `gg-launcher-${newVersion}.tar.gz`;
    const linuxPath = path.join(distDir, linuxFile);

    if (!fs.existsSync(installerPath)) {
      throw new Error(`Nie odnaleziono gotowego instalatora pod ścieżką: ${installerPath}`);
    }

    // Kopiuj do folderów Windows 11 i Linux
    try {
      const win11Dir = path.join(projectRoot, 'Windows 11');
      const linuxDir = path.join(projectRoot, 'Linux');
      if (fs.existsSync(win11Dir)) {
        fs.copyFileSync(installerPath, path.join(win11Dir, `GG-Launcher-Setup-Windows11.exe`));
        if (fs.existsSync(portablePath)) {
          fs.copyFileSync(portablePath, path.join(win11Dir, `GG-Launcher-Portable-Windows11.exe`));
        }
      }
      if (fs.existsSync(linuxDir) && fs.existsSync(linuxPath)) {
        fs.copyFileSync(linuxPath, path.join(linuxDir, `gg-launcher-${newVersion}-linux-x64.tar.gz`));
      }
    } catch (copyErr) {}

    if (mainWindow) {
      mainWindow.webContents.send('release-status', `[4/5] Tworzenie wydania v${newVersion} na GitHubie...`);
    }

    // 3. Tworzenie wydania (Release) na GitHubie
    const releaseRes = await fetch(`https://api.github.com/repos/${owner}/${repo}/releases`, {
      method: 'POST',
      headers: {
        'Authorization': `token ${token}`,
        'Accept': 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'User-Agent': 'GG-Launcher-Developer'
      },
      body: JSON.stringify({
        tag_name: `v${newVersion}`,
        name: `GG Launcher v${newVersion}`,
        body: `## GG Launcher v${newVersion}

### Dostępne platformy:
- Windows 11 / 10 (Setup i Portable, x64)
- Windows 7 / 8 / 8.1 (x64, Electron 22)
- Linux x64 (.tar.gz)
- Android (.apk)
- macOS (arm64 / x64)

### Najważniejsze funkcje:
- 7 kolorów tła (motywów): Czerwony, Niebieski, Zielony, Różowy, Fioletowy, Biały, Czarny
- Import / eksport paczek modów (.mrpack / .zip)
- Tryb lekkiego launchera (niskie zużycie zasobów w tle)
- FPS Boost (flagi JVM G1GC, optymalizacja options.txt, mody FPS z Modrinth)`,
        draft: false,
        prerelease: false
      })
    });

    if (!releaseRes.ok) {
      const errorText = await releaseRes.text();
      throw new Error(`Błąd GitHub API (Release creation): ${errorText}`);
    }

    const releaseData = await releaseRes.json();
    const releaseId = releaseData.id;

    if (mainWindow) {
      mainWindow.webContents.send('release-status', `[5/5] Przesyłanie plików instalatora na serwery GitHub...`);
    }

    // 4. Przesłanie skompilowanych plików do utworzonego wydania
    const uploadAsset = async (filePath, assetName) => {
      if (!fs.existsSync(filePath)) return;
      const fileBuffer = fs.readFileSync(filePath);
      const uploadUrl = `https://uploads.github.com/repos/${owner}/${repo}/releases/${releaseId}/assets?name=${encodeURIComponent(assetName)}`;
      const upRes = await fetch(uploadUrl, {
        method: 'POST',
        headers: {
          'Authorization': `token ${token}`,
          'Content-Type': 'application/octet-stream',
          'Content-Length': fileBuffer.length,
          'User-Agent': 'GG-Launcher-Developer'
        },
        body: fileBuffer
      });
      if (!upRes.ok) {
        const errorText = await upRes.text();
        throw new Error(`Błąd uploadu ${assetName}: ${errorText}`);
      }
    };

    await uploadAsset(installerPath, installerFile);
    if (fs.existsSync(linuxPath)) {
      await uploadAsset(linuxPath, linuxFile);
    }

    if (mainWindow) {
      mainWindow.webContents.send('release-status', `✓ Sukces! Aktualizacja v${newVersion} została opublikowana na GitHubie dla Windows i Linux!`);
    }

    return { success: true, version: newVersion };
  } catch (err) {
    if (mainWindow) {
      mainWindow.webContents.send('release-status', `❌ Błąd: ${err.message}`);
    }
    return { success: false, error: err.message };
  }
});

// ─── Real Server Status (HazardSMP2115.aternos.me) ───────────────────────────
ipcMain.handle('get-server-status', async (event, ip) => {
  const host = String(ip || 'HazardSMP2115.aternos.me').trim();
  if (!host) return { online: false, playersOnline: 0, playersMax: 0 };

  // Primary API: mcsrvstat.us v3 (handles Aternos & Java servers well)
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const res = await fetch(`https://api.mcsrvstat.us/3/${encodeURIComponent(host)}`, {
      headers: { 'User-Agent': 'GG-Launcher/1.0.4' },
      signal: controller.signal
    });
    clearTimeout(timer);
    if (res.ok) {
      const data = await res.json();
      if (data && typeof data.online === 'boolean') {
        const playersOnline = data.players && typeof data.players.online === 'number' ? data.players.online : 0;
        const playersMax = data.players && typeof data.players.max === 'number' ? data.players.max : 0;
        const version = data.version || '';
        const motd = data.motd && Array.isArray(data.motd.clean) ? data.motd.clean.join(' ') : '';
        return { online: data.online, playersOnline, playersMax, version, motd };
      }
    }
  } catch (err) {
    // Fallback below
  }

  // Fallback API: mcstatus.io v2
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const res = await fetch(`https://api.mcstatus.io/v2/status/java/${encodeURIComponent(host)}`, {
      headers: { 'User-Agent': 'GG-Launcher/1.0.4' },
      signal: controller.signal
    });
    clearTimeout(timer);
    if (res.ok) {
      const data = await res.json();
      if (data && typeof data.online === 'boolean') {
        return {
          online: data.online,
          playersOnline: data.players?.online ?? 0,
          playersMax: data.players?.max ?? 0,
          version: data.version?.name_clean || '',
          motd: data.motd?.clean || ''
        };
      }
    }
  } catch (err) {
    // Return offline if both APIs fail
  }

  return { online: false, playersOnline: 0, playersMax: 0 };
});

// ─── Built-in Discord Rich Presence (Zero-dependency IPC) ────────────────────
const net = require('net');
// Możesz podmienić to ID na własne z https://discord.com/developers/applications (nazwa aplikacji: "GG Launcher")
const DISCORD_CLIENT_ID = process.env.GG_DISCORD_CLIENT_ID || '1565684137174638753';

let discordSocket = null;
let discordReady = false;
let discordConnecting = false;
let discordStartTime = Math.floor(Date.now() / 1000);
let currentDiscordActivity = {
  details: 'W GG Launcher v1.0.4',
  state: 'Przegląda launcher',
  startTimestamp: discordStartTime
};

function encodeDiscordPacket(op, payload) {
  const data = Buffer.from(JSON.stringify(payload), 'utf8');
  const packet = Buffer.alloc(8 + data.length);
  packet.writeInt32LE(op, 0);
  packet.writeInt32LE(data.length, 4);
  data.copy(packet, 8);
  return packet;
}

function getDiscordPipePath(index) {
  if (process.platform === 'win32') {
    return `\\\\?\\pipe\\discord-ipc-${index}`;
  }
  const dir = process.env.XDG_RUNTIME_DIR || process.env.TMPDIR || process.env.TMP || process.env.TEMP || '/tmp';
  return path.join(dir, `discord-ipc-${index}`);
}

function sendDiscordActivity(activity) {
  if (!discordSocket || !discordReady) return false;
  try {
    const payload = {
      cmd: 'SET_ACTIVITY',
      args: {
        pid: process.pid,
        activity: {
          details: activity.details || 'W GG Launcher v1.0.4',
          state: activity.state || 'Gotowy do gry',
          timestamps: {
            start: activity.startTimestamp || discordStartTime
          },
          assets: {
            large_text: 'GG Launcher v1.0.4'
          }
        }
      },
      nonce: String(Date.now())
    };
    discordSocket.write(encodeDiscordPacket(1, payload));
    return true;
  } catch (e) {
    return false;
  }
}

function connectDiscordIPC(pipeIndex = 0) {
  if (discordConnecting || discordReady || pipeIndex > 9) return;
  discordConnecting = true;

  const pipePath = getDiscordPipePath(pipeIndex);
  const socket = net.createConnection(pipePath);
  let buffer = Buffer.alloc(0);

  socket.once('connect', () => {
    discordSocket = socket;
    discordConnecting = false;
    try {
      socket.write(encodeDiscordPacket(0, { v: 1, client_id: DISCORD_CLIENT_ID }));
    } catch (e) {
      socket.destroy();
    }
  });

  socket.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 8) {
      const op = buffer.readInt32LE(0);
      const len = buffer.readInt32LE(4);
      if (buffer.length < 8 + len) break;
      const body = buffer.slice(8, 8 + len).toString('utf8');
      buffer = buffer.slice(8 + len);
      try {
        const msg = JSON.parse(body);
        if (op === 1 && msg.evt === 'READY') {
          discordReady = true;
          sendDiscordActivity(currentDiscordActivity);
        } else if (op === 1 && msg.evt === 'ERROR') {
          console.error('[DISCORD RPC ERROR]', msg.data || msg);
        }
      } catch (e) {}
    }
  });

  socket.on('error', () => {
    discordConnecting = false;
    if (discordSocket === socket) {
      discordSocket = null;
      discordReady = false;
    }
    if (!discordReady && pipeIndex < 9) {
      connectDiscordIPC(pipeIndex + 1);
    }
  });

  socket.on('close', () => {
    discordConnecting = false;
    if (discordSocket === socket) {
      discordSocket = null;
      discordReady = false;
    }
  });
}

ipcMain.handle('set-discord-presence', (event, options) => {
  const { details, state, resetTimer } = options || {};
  if (resetTimer) discordStartTime = Math.floor(Date.now() / 1000);
  currentDiscordActivity = {
    details: details || 'W GG Launcher v1.0.4',
    state: state || 'Przegląda launcher',
    startTimestamp: discordStartTime
  };
  if (!discordReady) {
    connectDiscordIPC(0);
    return { success: false, connected: false };
  }
  const ok = sendDiscordActivity(currentDiscordActivity);
  return { success: ok, connected: discordReady };
});

ipcMain.handle('get-discord-status', () => {
  return { connected: discordReady };
});

app.whenReady().then(() => {
  setTimeout(() => connectDiscordIPC(0), 2000);
  setInterval(() => {
    if (!discordReady && !discordConnecting) {
      connectDiscordIPC(0);
    }
  }, 15000);
});

app.on('before-quit', () => {
  if (discordSocket) {
    try { discordSocket.destroy(); } catch (e) {}
    discordSocket = null;
    discordReady = false;
  }
});

// ─── Crash Log Analyzer (Auto-diagnoza Exit Code 1) ──────────────────────────
ipcMain.handle('analyze-crash', async (event, options) => {
  try {
    const { gameDirectory, exitCode } = options || {};
    const gameRoot = gameDirectory || path.join(app.getPath('appData'), '.minecraft');

    const latestLogPath = path.join(gameRoot, 'logs', 'latest.log');
    const crashDir = path.join(gameRoot, 'crash-reports');

    let latestCrashPath = null;
    let rawReport = '';

    if (fs.existsSync(crashDir)) {
      const files = fs.readdirSync(crashDir)
        .filter(f => f.endsWith('.txt'))
        .map(f => ({ name: f, full: path.join(crashDir, f), mtime: fs.statSync(path.join(crashDir, f)).mtimeMs }))
        .sort((a, b) => b.mtime - a.mtime);
      if (files.length > 0) {
        latestCrashPath = files[0].full;
        rawReport = fs.readFileSync(latestCrashPath, 'utf8').slice(0, 12000);
      }
    }

    if (!rawReport && fs.existsSync(latestLogPath)) {
      const content = fs.readFileSync(latestLogPath, 'utf8');
      rawReport = content.slice(-12000);
    }

    if (!rawReport) {
      return {
        success: true,
        summary: `Gra zamknęła się z kodem wyjścia ${exitCode ?? 1}`,
        reason: 'Nie znaleziono pliku latest.log ani raportu w folderze crash-reports.',
        suggestion: 'Uruchom grę ponownie i sprawdź zakładkę Konsola, aby zobaczyć dokładne komunikaty.',
        rawReport: `Brak logów w ${gameRoot}`
      };
    }

    const lower = rawReport.toLowerCase();
    let summary = `Crash gry (kod wyjścia ${exitCode ?? 1})`;
    let reason = 'Wykryto nieznany błąd podczas uruchamiania lub gry.';
    let suggestion = 'Skopiuj raport do schowka i sprawdź ostatnie dodane mody lub ustawienia pamięci RAM.';

    // 1. Out of memory
    if (lower.includes('outofmemoryerror') || lower.includes('java heap space')) {
      summary = 'Za mało przypisanego RAM-u';
      reason = 'Minecraft zużył całą przydzieloną pamięć RAM (java.lang.OutOfMemoryError).';
      suggestion = 'Wejdź w Ustawienia i zwiększ limit RAM (np. do 4–6 GB, albo 8 GB dla dużych paczek modów).';
    }
    // 2. Incompatible Java version
    else if (lower.includes('unsupportedclassversionerror') || lower.includes('class file version')) {
      summary = 'Niezgodna wersja Javy';
      reason = 'Ta wersja Minecrafta lub jeden z modów wymaga nowszej lub starszej wersji Javy.';
      suggestion = 'Wyczyść ręczną ścieżkę Javy w Ustawieniach — GG Launcher automatycznie użyje odpowiedniej Javy (8 / 17 / 21).';
    }
    // 3. Missing mod / dependency
    else if (lower.includes('missing or unsupported mandatory dependencies') || lower.includes('requires ') || lower.includes('geckolib') || lower.includes('fabric-api')) {
      const depMatch = rawReport.match(/Mod\s+'([^']+)'\s+\([^)]+\)\s+requires\s+[^\n]*?'([^']+)'/i)
        || rawReport.match(/requires\s+([a-z0-9_-]{3,})\s+to\s+be\s+installed/i);
      const missingName = lower.includes('geckolib') ? 'GeckoLib'
        : lower.includes('architectury') ? 'Architectury API'
        : lower.includes('cloth-config') ? 'Cloth Config'
        : lower.includes('fabric-api') ? 'Fabric API'
        : (depMatch ? (depMatch[2] || depMatch[1]) : 'wymagany mod biblioteczny');
      summary = `Brakuje moda: ${missingName}`;
      reason = `Jeden z zainstalowanych modów wymaga dodatkowej biblioteki (${missingName}), której nie ma w folderze mods.`;
      suggestion = `Zainstaluj brakujący mod „${missingName}” w zakładce GG Mods (dla tej samej wersji Minecrafta).`;
    }
    // 4. Duplicate mod
    else if (lower.includes('duplicate mod') || lower.includes('found duplicate mods') || lower.includes('multiple mods with id')) {
      summary = 'Zduplikowany mod w folderze mods';
      reason = 'W folderze mods znajdują się dwie kopie lub dwie różne wersje tego samego moda.';
      suggestion = 'Usuń starszą/zduplikowaną wersję pliku .jar z folderu mods.';
    }
    // 5. GPU / OpenGL / GLFW
    else if (lower.includes('pixel format not accelerated') || lower.includes('glfw error') || lower.includes('opengl')) {
      summary = 'Błąd sterowników karty graficznej (OpenGL)';
      reason = 'Nie udało się zainicjować okna gry lub sterownika graficznego.';
      suggestion = 'Zaktualizuj sterowniki karty graficznej (NVIDIA / AMD / Intel) i upewnij się, że gra nie odpala się przez zdalny pulpit.';
    }
    // 6. Mixin failure
    else if (lower.includes('mixinapplyerror') || lower.includes('mixin transformation')) {
      summary = 'Konflikt modów (błąd Mixin)';
      reason = 'Dwa mody próbują zmienić ten sam fragment kodu gry lub mod jest z innej wersji Minecrafta.';
      suggestion = 'Sprawdź, czy wszystkie mody pasują do Twojej wersji Minecrafta i loadera (Fabric / Quilt / Forge).';
    }

    return {
      success: true,
      summary,
      reason,
      suggestion,
      reportFile: latestCrashPath || latestLogPath,
      rawReport
    };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// ─── Clear Cache / Old Temporary Files ───────────────────────────────────────
ipcMain.handle('clear-cache', async (event, options) => {
  try {
    const { gameDirectory } = options || {};
    const gameRoot = gameDirectory || path.join(app.getPath('appData'), '.minecraft');
    const targets = [
      path.join(gameRoot, '.gglauncher', 'cache'),
      path.join(gameRoot, 'webcache'),
      path.join(gameRoot, 'webcache2'),
      path.join(gameRoot, 'crash-reports'),
      path.join(gameRoot, 'logs')
    ];

    let freedBytes = 0;
    let removedFiles = 0;

    function deleteContents(dir) {
      if (!fs.existsSync(dir)) return;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        try {
          if (entry.isDirectory()) {
            deleteContents(full);
            fs.rmdirSync(full);
          } else {
            freedBytes += fs.statSync(full).size;
            fs.unlinkSync(full);
            removedFiles++;
          }
        } catch (e) {}
      }
    }

    for (const t of targets) deleteContents(t);

    // Clear Electron session cache as well
    if (mainWindow && !mainWindow.isDestroyed()) {
      try { await mainWindow.webContents.session.clearCache(); } catch (e) {}
    }

    const freedMB = (freedBytes / (1024 * 1024)).toFixed(2);
    return { success: true, freedMB, removedFiles };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// ─── Manual Update Check + Auto-Install (GitHub Releases / electron-updater style) ──
ipcMain.handle('check-updates-manual', async () => {
  try {
    const pkg = require('./package.json');
    const update = await checkForUpdates();
    if (update) {
      return { success: true, hasUpdate: true, currentVersion: pkg.version, latestVersion: update.version, downloadUrl: update.downloadUrl };
    }
    return { success: true, hasUpdate: false, currentVersion: pkg.version, latestVersion: pkg.version };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('install-update-now', async (event, options) => {
  try {
    const { downloadUrl, version } = options || {};
    if (!downloadUrl) return { success: false, error: 'Brak linku do pobrania aktualizacji.' };
    const dest = path.join(app.getPath('temp'), `GG-Launcher-Setup-${version || 'latest'}.exe`);
    await downloadUpdateFile(downloadUrl, dest, (pct) => {
      if (mainWindow) mainWindow.webContents.send('update-download-progress', pct);
    });
    const { spawn } = require('child_process');
    spawn(dest, ['/S'], { detached: true, stdio: 'ignore' }).unref();
    setTimeout(() => app.quit(), 800);
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});
