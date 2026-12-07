'use strict';
/*
 * legacy-migrator 포터블 실행기 (Windows / macOS 공용)
 *  - 빈 포트(기본 3456, 사용 중이면 자동 증가)에서 standalone 서버를 127.0.0.1 로만 띄운다.
 *  - 서버가 준비되면 기본 브라우저를 자동으로 연다.
 *  - 개인 데이터는 이 폴더가 아닌 사용자 데이터 홈에 저장된다(앱 내부 처리).
 * 옵션: --no-open (브라우저 자동 실행 안 함), 환경변수 LEGACY_MIGRATOR_PORT (시작 포트)
 * 이 파일은 구버전 Node 에서도 한국어 안내가 나오도록 보수적인 문법만 사용한다.
 */
var fs = require('fs');
var path = require('path');
var net = require('net');
var http = require('http');
var cp = require('child_process');

var HOST = '127.0.0.1';
var DEFAULT_PORT = 3456;
var MIN_NODE_MAJOR = 20;

function isPortFree(port, host) {
  return new Promise(function (resolve) {
    var srv = net.createServer();
    srv.once('error', function () {
      resolve(false);
    });
    srv.once('listening', function () {
      srv.close(function () {
        resolve(true);
      });
    });
    srv.listen(port, host || HOST);
  });
}

function findFreePort(start, maxTries, host) {
  var tries = maxTries || 100;
  function attempt(port, left) {
    if (left <= 0 || port > 65535) return Promise.reject(new Error('사용 가능한 포트를 찾지 못했습니다 (시작 포트 ' + start + ').'));
    return isPortFree(port, host).then(function (free) {
      return free ? port : attempt(port + 1, left - 1);
    });
  }
  return attempt(start, tries);
}

function waitReady(url, timeoutMs, isAlive) {
  var deadline = Date.now() + timeoutMs;
  return new Promise(function (resolve, reject) {
    function poll() {
      if (isAlive && !isAlive()) return reject(new Error('서버가 시작 도중 종료되었습니다.'));
      var req = http.get(url, function (res) {
        res.resume();
        resolve();
      });
      req.on('error', function () {
        if (Date.now() > deadline) return reject(new Error('서버 시작 시간이 초과되었습니다.'));
        setTimeout(poll, 300);
      });
      req.setTimeout(2000, function () {
        req.destroy();
      });
    }
    poll();
  });
}

function openBrowser(url) {
  try {
    var child;
    if (process.platform === 'win32') child = cp.spawn('cmd', ['/c', 'start', '""', url], { stdio: 'ignore', detached: true, windowsHide: true });
    else if (process.platform === 'darwin') child = cp.spawn('open', [url], { stdio: 'ignore', detached: true });
    else child = cp.spawn('xdg-open', [url], { stdio: 'ignore', detached: true });
    child.on('error', function () {});
    child.unref();
    return true;
  } catch (e) {
    return false;
  }
}

function main() {
  var major = parseInt(process.versions.node.split('.')[0], 10);
  if (major < MIN_NODE_MAJOR) {
    console.error('');
    console.error('[안내] Node.js ' + process.versions.node + ' 은(는) 너무 오래된 버전입니다.');
    console.error('       Node.js ' + MIN_NODE_MAJOR + ' 이상(LTS 20 또는 22 권장)을 설치한 뒤 다시 실행해 주세요.');
    console.error('       https://nodejs.org  또는 사내 소프트웨어 포털');
    process.exit(1);
  }
  var root = __dirname;
  var serverJs = path.join(root, 'server.js');
  if (!fs.existsSync(serverJs)) {
    console.error('[오류] server.js 를 찾을 수 없습니다. 압축을 완전히 풀었는지, 폴더 구조가 그대로인지 확인해 주세요.');
    process.exit(1);
  }
  var noOpen = process.argv.indexOf('--no-open') !== -1 || process.env.LEGACY_MIGRATOR_NO_OPEN === '1';
  var startPort = parseInt(process.env.LEGACY_MIGRATOR_PORT || '', 10) || DEFAULT_PORT;

  findFreePort(startPort, 100, HOST)
    .then(function (port) {
      var url = 'http://' + HOST + ':' + port;
      if (port !== startPort) console.log('[안내] 포트 ' + startPort + ' 은(는) 사용 중이어서 ' + port + ' 을(를) 사용합니다.');
      console.log('legacy-migrator 를 시작합니다...');
      var env = {};
      Object.keys(process.env).forEach(function (k) {
        env[k] = process.env[k];
      });
      env.PORT = String(port);
      env.HOSTNAME = HOST; // Windows 는 HOSTNAME 이 PC 이름으로 이미 설정되어 있으므로 반드시 덮어쓴다
      env.NODE_ENV = 'production';
      env.NEXT_TELEMETRY_DISABLED = '1';
      var alive = true;
      var child = cp.spawn(process.execPath, [serverJs], { cwd: root, env: env, stdio: 'inherit' });
      child.on('exit', function (code) {
        alive = false;
        if (code) console.error('[오류] 서버가 종료되었습니다 (코드 ' + code + ').');
        process.exit(code || 0);
      });
      child.on('error', function (e) {
        console.error('[오류] 서버를 시작하지 못했습니다: ' + e.message);
        process.exit(1);
      });
      function stop() {
        if (alive) child.kill();
      }
      process.on('SIGINT', stop);
      process.on('SIGTERM', stop);
      process.on('exit', stop);

      return waitReady(url + '/api/status', 60000, function () {
        return alive;
      }).then(function () {
        console.log('');
        console.log('  실행 중: ' + url);
        console.log('  종료하려면 이 창을 닫거나 Ctrl+C 를 누르세요.');
        console.log('');
        if (!noOpen && !openBrowser(url)) console.log('  브라우저가 열리지 않으면 위 주소를 직접 입력해 주세요.');
      });
    })
    .catch(function (e) {
      console.error('[오류] ' + e.message);
      process.exit(1);
    });
}

if (require.main === module) main();
else module.exports = { isPortFree: isPortFree, findFreePort: findFreePort, waitReady: waitReady, DEFAULT_PORT: DEFAULT_PORT };
