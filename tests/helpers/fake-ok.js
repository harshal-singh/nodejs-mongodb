const { parentPort, workerData } = require('worker_threads');
parentPort.postMessage({ type: 'progress', progress: { rowsRead: 10, accepted: 9, rejected: 1 } });
parentPort.postMessage({ type: 'done', summary: { rowsRead: 10, accepted: 9, rejected: 1, note: 'file was ' + workerData.originalName } });
