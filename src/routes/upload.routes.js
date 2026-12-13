// @ts-check
//
// Upload routes, mounted at /api/upload.
//   POST /api/upload          accepts a .csv/.xlsx file, starts an import, responds 202 + { jobId }
//   GET  /api/upload/:jobId   returns the job record (status, progress, summary)

const path = require('path');
const express = require('express');
const multer = require('multer');
const { startImport, getJob } = require('../services/importService');

const router = express.Router();

const UPLOAD_DIR = path.join(__dirname, '..', '..', 'uploads'); // git-ignored
const MAX_FILE_SIZE = 50 * 1024 * 1024; // 50 MB
const ALLOWED_EXTENSIONS = ['.csv', '.xlsx'];

// Files are streamed to disk under random names (no extension), so large uploads are never
// held in memory. multer creates `dest` if it does not exist.
const upload = multer({
  dest: UPLOAD_DIR,
  limits: { fileSize: MAX_FILE_SIZE, files: 1 },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (ALLOWED_EXTENSIONS.includes(ext)) {
      cb(null, true);
    } else {
      // The status property is picked up by the error handler.
      cb(Object.assign(new Error('Only .csv and .xlsx files are allowed'), { status: 400 }));
    }
  },
});

// Expects exactly one file in the form field named "file".
router.post('/', upload.single('file'), (req, res) => {
  if (!req.file) {
    res.status(400).json({ error: "No file received. Send multipart/form-data with a file in the field named 'file'." });
    return;
  }

  const job = startImport({ filePath: req.file.path, originalName: req.file.originalname });

  // 202: the import continues in the background; clients poll statusUrl.
  res.status(202).json({
    jobId: job.id,
    status: job.status,
    statusUrl: `/api/upload/${job.id}`,
  });
});

router.get('/:jobId', (req, res) => {
  const job = getJob(req.params.jobId);
  if (!job) {
    res.status(404).json({ error: 'Job not found (it may be older than the last 100 jobs, or the server restarted)' });
    return;
  }
  res.json(job);
});

module.exports = router;
