const express = require('express');
const mysql = require('mysql2/promise');
const bodyParser = require('body-parser');
const cors = require('cors');
const { v4: uuidv4 } = require('uuid');
const path = require('path');
const multer = require('multer');
const fs = require('fs');

const app = express();
const port = process.env.PORT || 3000;

// CORS Configuration
app.use(cors({
  origin: '*',
  methods: ['GET', 'POST', 'PUT', 'DELETE'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Request-ID']
}));

app.use(bodyParser.json());

// Request ID middleware
app.use((req, res, next) => {
  req.requestId = uuidv4();
  next();
});
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const uploadDir = path.join(__dirname, 'public', 'recordings');
    if (!fs.existsSync(uploadDir)) {
      fs.mkdirSync(uploadDir, { recursive: true });
    }
    cb(null, uploadDir);
  },
  filename: (req, file, cb) => {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
    cb(null, 'recording-' + uniqueSuffix + path.extname(file.originalname));
  }
});

const upload = multer({ 
  storage: storage,
  limits: {
    fileSize: 50 * 1024 * 1024 // 50MB limit
  },
  fileFilter: (req, file, cb) => {
    if (file.mimetype === 'audio/mpeg' || file.mimetype === 'audio/mp3') {
      cb(null, true);
    } else {
      cb(new Error('Invalid file type. Only MP3 files are allowed.'), false);
    }
  }
});
// MySQL Pool Setup
const pool = mysql.createPool({
  host: '182.191.84.211',
  user: 'developer',
  password: 'Pak@123#',
  database: 'crm_smart_db',
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0
});

// Database Connection Check
pool.getConnection()
  .then(conn => {
    console.log('✅ MySQL connected!');
    conn.release();
  })
  .catch(err => {
    console.error('❌ MySQL connection failed:', err);
    process.exit(1);
  });

// Error Handler Middleware
app.use((err, req, res, next) => {
  const errorId = req.requestId || uuidv4();
  console.error(`[${new Date().toISOString()}] [${errorId}]`, err);
  res.status(500).json({
    success: false,
    message: 'Internal server error',
    errorId,
    timestamp: new Date().toISOString()
  });
});

app.post('/login', async (req, res) => {
  const { loginValue, password } = req.body;
  
  if (!loginValue || !password) {
    return res.status(400).json({
      success: false,
      message: 'Email/username and password are required',
      requestId: req.requestId
    });
  }

  try {
    const query = `
      SELECT ID, c_code, email, user_name, role 
      FROM user_reg 
      WHERE (email = ? OR user_name = ?) 
        AND password = ? 
      LIMIT 1
    `;

    const [results] = await pool.query(query, [loginValue, loginValue, password]);

    if (results.length > 0) {
      const user = results[0];
      
      // Validate user role
      if (!user.role || user.role.toLowerCase() !== 'marketing') {
        console.warn(`[${req.requestId}] Login attempt with wrong role: ${user.role || 'undefined'}`);
        return res.status(403).json({
          success: false,
          message: 'Access denied: Only Marketing users can login',
          requestId: req.requestId
        });
      }

      // Validate required fields
      if (!user.ID || !user.c_code) {
        console.error(`[${req.requestId}] Invalid user data structure`, user);
        return res.status(500).json({
          success: false,
          message: 'Invalid user data structure',
          requestId: req.requestId
        });
      }

      return res.json({
        success: true,
        message: 'Login successful',
        user: user,
        requestId: req.requestId
      });
    } else {
      console.warn(`[${req.requestId}] Failed login attempt for: ${loginValue}`);
      
      // Check if user exists but wrong password
      const [userExists] = await pool.query(
        `SELECT 1 FROM user_reg WHERE (email = ? OR user_name = ?) LIMIT 1`,
        [loginValue, loginValue]
      );
      
      if (userExists.length > 0) {
        return res.status(401).json({
          success: false,
          message: 'Invalid password',
          requestId: req.requestId
        });
      }
      
      return res.status(401).json({
        success: false,
        message: 'Invalid email/username or password',
        requestId: req.requestId
      });
    }
  } catch (err) {
    handleDatabaseError(err, req, res);
  }
});

// Leads API with enhanced error handling
// Add this new endpoint to your server.js
// Add this new endpoint to fetch sites
app.post('/api/sites', async (req, res) => {
  const { cCode } = req.body;

  if (!cCode) {
    return res.status(400).json({
      success: false,
      message: 'Company Code is required',
      requestId: req.requestId
    });
  }

  try {
    const query = `
      SELECT 
        sitename as site_name,
        IFNULL(sitename, 'Unspecified Site') as display_name
      FROM sites_tbl 
      WHERE c_code = ?
      ORDER BY sitename ASC
    `;

    const [results] = await pool.query(query, [cCode]);

    return res.json({
      success: true,
      sites: results,
      requestId: req.requestId
    });
  } catch (err) {
    handleDatabaseError(err, req, res);
  }
});
// Modify your existing leads endpoint to handle site filtering
// Modify the leads endpoint in server.js
app.post('/api/leads', async (req, res) => {
  const { userId, cCode, siteName } = req.body;

  if (!userId || !cCode) {
    return res.status(400).json({
      success: false,
      message: 'User ID and Company Code are required',
      requestId: req.requestId
    });
  }

  try {
    let query = `
      SELECT 
        l.leadid,
        l.c_name,
        l.c_phone,
        l.status,
        l.nextdate,
        l.assigndate,
        l.site_name,
        l.reason,
        DATE_FORMAT(l.createddate, '%Y-%m-%d %H:%i:%s') as date_created,
        (
          SELECT MAX(cl.createdatetime) 
          FROM tb_call_log cl 
          WHERE cl.leadid = l.leadid
        ) as last_call_date,
        (
          SELECT cl.call_duration 
          FROM tb_call_log cl 
          WHERE cl.leadid = l.leadid 
          ORDER BY cl.createdatetime DESC 
          LIMIT 1
        ) as last_call_duration,
        (
          SELECT f.remarks 
          FROM tbl_followups f 
          WHERE f.leadid = l.leadid 
          ORDER BY f.created_at DESC 
          LIMIT 1
        ) as last_followup_remarks,
        (
          SELECT m.remarks 
          FROM tbl_meetings m 
          WHERE m.leadid = l.leadid 
          ORDER BY m.created_at DESC 
          LIMIT 1
        ) as last_meeting_remarks,
        (
          SELECT MAX(m.meeting_date) 
          FROM tbl_meetings m 
          WHERE m.leadid = l.leadid
        ) as last_meeting_date,
        (
          SELECT MAX(f.followup_date) 
          FROM tbl_followups f 
          WHERE f.leadid = l.leadid
        ) as last_followup_date
      FROM tbl_leads l
      WHERE l.assign_toid = ? AND l.c_code = ?
    `;

    const params = [userId, cCode];

    // Add site filter if provided
    if (siteName && siteName !== 'All Sites') {
      query += ' AND l.site_name = ?';
      params.push(siteName);
    }

    query += ' ORDER BY l.nextdate ASC, l.createddate DESC';

    const [results] = await pool.query(query, params);

    const processedLeads = results.map(lead => ({
      leadid: lead.leadid,
      c_name: lead.c_name || 'No Name',
      c_phone: lead.c_phone || '',
      status: lead.status || 'New',
      nextdate: lead.nextdate ? new Date(lead.nextdate).toISOString() : null,
      assign_date: lead.assigndate ? new Date(lead.assigndate).toISOString() : null,
      date_created: lead.date_created,
      last_call_date: lead.last_call_date ? new Date(lead.last_call_date).toISOString() : null,
      last_call_duration: lead.last_call_duration || null,
      site_name: lead.site_name || null,
      reason: lead.reason || null,
      last_followup_remarks: lead.last_followup_remarks || null,
      last_meeting_remarks: lead.last_meeting_remarks || null,
      last_meeting_date: lead.last_meeting_date ? new Date(lead.last_meeting_date).toISOString() : null,
      last_followup_date: lead.last_followup_date ? new Date(lead.last_followup_date).toISOString() : null
    }));

    return res.json({
      success: true,
      leads: processedLeads,
      requestId: req.requestId
    });
  } catch (err) {
    handleDatabaseError(err, req, res);
  }
});
// Add this to your server.js/index.js
app.post('/api/update-recording-path', async (req, res) => {
    const { leadId, recordingPath } = req.body;

    if (!leadId || !recordingPath) {
        return res.status(400).json({
            success: false,
            message: 'Lead ID and recording path are required',
            requestId: req.requestId
        });
    }

    try {
        // First update the call log
        const [callLogResult] = await pool.query(
            `UPDATE tb_call_log 
             SET recordingpath = ?
             WHERE leadid = ? 
             ORDER BY createdatetime DESC 
             LIMIT 1`,
            [recordingPath, leadId]
        );

        // Then update the lead record
        const [leadResult] = await pool.query(
            `UPDATE tbl_leads 
             SET has_recording = 1 
             WHERE leadid = ?`,
            [leadId]
        );

        return res.json({
            success: true,
            message: 'Recording path updated successfully',
            requestId: req.requestId
        });
    } catch (err) {
        handleDatabaseError(err, req, res);
    }
});
app.post('/api/upload-recording', upload.single('recording'), async (req, res) => {
    const { leadId, phoneNumber, userId, cCode } = req.body;
    
    if (!req.file) {
        return res.status(400).json({
            success: false,
            message: 'No recording file uploaded',
            requestId: req.requestId
        });
    }

    if (!leadId || !phoneNumber || !userId || !cCode) {
        // Clean up the uploaded file if request is invalid
        fs.unlink(req.file.path, () => {});
        return res.status(400).json({
            success: false,
            message: 'All fields are required (leadId, phoneNumber, userId, cCode)',
            requestId: req.requestId
        });
    }

    try {
        const recordingPath = `/recordings/${req.file.filename}`;
        const fullUrl = `https://33904a463f03.ngrok-free.app${recordingPath}`;

        // Update the call log in database
        const [result] = await pool.query(
            `UPDATE tb_call_log 
             SET recordingpath = ?
             WHERE leadid = ? 
             ORDER BY createdatetime DESC 
             LIMIT 1`,
            [fullUrl, leadId]
        );

        // Also update the lead record
        await pool.query(
            `UPDATE tbl_leads 
             SET has_recording = 1 
             WHERE leadid = ?`,
            [leadId]
        );

        return res.json({
            success: true,
            message: 'Recording uploaded successfully',
            filePath: fullUrl,
            requestId: req.requestId
        });
    } catch (err) {
        // Clean up the uploaded file if error occurs
        fs.unlink(req.file.path, () => {});
        handleDatabaseError(err, req, res);
    }
});

app.use('/recordings', express.static(path.join(__dirname, 'public', 'recordings')));
// Get notification count
app.post('/api/notification-count', async (req, res) => {
  const { userId } = req.body;

  if (!userId) {
    return res.status(400).json({
      success: false,
      message: 'User ID is required',
      requestId: req.requestId
    });
  }

  try {
    const query = `
      SELECT COUNT(task_id) as count 
      FROM taskTB 
      WHERE assignid = ? 
        AND status = 'New'
    `;

    const [results] = await pool.query(query, [userId]);

    return res.json({
      success: true,
      count: results[0].count || 0,
      requestId: req.requestId
    });
  } catch (err) {
    handleDatabaseError(err, req, res);
  }
});

// Get tasks for user
app.post('/api/tasks', async (req, res) => {
  const { userId } = req.body;

  if (!userId) {
    return res.status(400).json({
      success: false,
      message: 'User ID is required',
      requestId: req.requestId
    });
  }

  try {
    const query = `
      SELECT 
        task_id,
        title,
        notes,
        status,
        DATE_FORMAT(due_date, '%Y-%m-%d %H:%i:%s') as due_date,
        DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') as created_at
      FROM taskTB
      WHERE assignid = ?
      ORDER BY 
        CASE WHEN status = 'New' THEN 0
             WHEN status = 'Pending' THEN 1
             ELSE 2 END,
        due_date ASC
    `;

    const [results] = await pool.query(query, [userId]);

    return res.json({
      success: true,
      tasks: results,
      requestId: req.requestId
    });
  } catch (err) {
    handleDatabaseError(err, req, res);
  }
});

// Update task status - Only updates status and updated_at fields
app.post('/api/update-task', async (req, res) => {
  const { taskId, userId, status, notes } = req.body;

  if (!taskId || !userId || !status) {
    return res.status(400).json({
      success: false,
      message: 'Task ID, User ID and Status are required',
      requestId: req.requestId
    });
  }

  // Validate status
  const validStatuses = ['New', 'Pending', 'Completed'];
  if (!validStatuses.includes(status)) {
    return res.status(400).json({
      success: false,
      message: 'Invalid status. Must be New, Pending, or Completed',
      requestId: req.requestId
    });
  }

  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();

    // First get the current task data before updating
    const [currentTask] = await connection.query(
      'SELECT status FROM taskTB WHERE task_id = ? AND assignid = ?',
      [taskId, userId]
    );

    if (currentTask.length === 0) {
      await connection.rollback();
      return res.status(404).json({
        success: false,
        message: 'Task not found or not assigned to user',
        requestId: req.requestId
      });
    }

    const oldStatus = currentTask[0].status;

    // Update ONLY the status and updated_at fields
    const updateQuery = `
      UPDATE taskTB 
      SET status = ?, 
          updated_at = NOW()
      WHERE task_id = ? AND assignid = ?
    `;

    const [updateResult] = await connection.query(updateQuery, 
      [status, taskId, userId]
    );

    if (updateResult.affectedRows === 0) {
      await connection.rollback();
      return res.status(404).json({
        success: false,
        message: 'Task not found or not assigned to user',
        requestId: req.requestId
      });
    }

    // Then add to task history with old and new status values
    const historyQuery = `
      INSERT INTO tasklogTB (
        task_id,
        user_id,
        status,
        old_value,
        new_value,
        notes
      ) VALUES (?, ?, ?, ?, ?, ?)
    `;

    await connection.query(historyQuery, [
      taskId,
      userId,
      'Status Changed',
      oldStatus,
      status,
      notes || null // Store only the provided notes or null if none
    ]);

    await connection.commit();

    return res.json({
      success: true,
      message: 'Task status updated successfully',
      requestId: req.requestId
    });
  } catch (err) {
    if (connection) await connection.rollback();
    console.error('Error updating task status:', err);
    return res.status(500).json({
      success: false,
      message: 'Internal server error while updating task status',
      error: err.message,
      requestId: req.requestId
    });
  } finally {
    if (connection) connection.release();
  }
});
app.post('/api/call-log', async (req, res) => {
  const { leadId, userId, cCode, callLogs } = req.body;

  if (!leadId || !userId || !cCode || !callLogs || !Array.isArray(callLogs)) {
    return res.status(400).json({
      success: false,
      message: 'Missing required fields',
      requestId: req.requestId
    });
  }

  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();

    const insertedLogs = [];
    const now = new Date();

    for (const log of callLogs) {
      // Validate required fields
      if (!log.callDuration || typeof log.callDuration !== 'string') {
        console.warn('Invalid call duration format');
        continue;
      }

      // Check for existing log using the unique call ID
      if (log.callUniqueId) {
        const [existing] = await connection.query(
          `SELECT 1 FROM tb_call_log 
           WHERE call_unique_id = ? 
           LIMIT 1`,
          [log.callUniqueId]
        );

        if (existing.length > 0) {
          continue; // Skip if already exists
        }
      }

      // Additional check using multiple fields as fallback
      const [existingFallback] = await connection.query(
        `SELECT 1 FROM tb_call_log 
         WHERE leadid = ? 
           AND userid = ? 
           AND call_duration = ? 
           AND DATE(call_date) = DATE(?)
           AND substatus = ?
         LIMIT 1`,
        [
          leadId,
          userId,
          log.callDuration,
          log.callLogDate || now,
          log.subStatus || 'Unknown'
        ]
      );

      if (existingFallback.length > 0) {
        continue; // Skip if already exists
      }

      // Insert new call log
      const [result] = await connection.query(
        `INSERT INTO tb_call_log (
          leadid, userid, call_duration, c_code, 
          callstatus, call_type, substatus, 
          call_date, createdatetime, currdate,
          call_unique_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW(), CURDATE(), ?)`,
        [
          leadId,
          userId,
          log.callDuration,
          cCode,
          log.callStatus || 'Unknown',
          log.callType || 'Phone',
          log.subStatus || 'Unknown',
          log.callLogDate || now,
          log.callUniqueId || null
        ]
      );

      insertedLogs.push(result.insertId);
    }

    if (insertedLogs.length > 0) {
      // Update lead's last call date
      await connection.query(
        `UPDATE tbl_leads 
         SET last_call_date = NOW() 
         WHERE leadid = ? AND c_code = ?`,
        [leadId, cCode]
      );

      await connection.commit();
      
      return res.json({
        success: true,
        message: `${insertedLogs.length} call(s) logged successfully`,
        logs: insertedLogs,
        requestId: req.requestId
      });
    } else {
      await connection.rollback();
      return res.json({
        success: true,
        message: 'All calls already logged',
        duplicate: true,
        requestId: req.requestId
      });
    }
  } catch (err) {
    if (connection) await connection.rollback();
    handleDatabaseError(err, req, res);
  } finally {
    if (connection) connection.release();
  }
});
app.post('/api/sites', async (req, res) => {
  const { cCode } = req.body;

  if (!cCode) {
    return res.status(400).json({
      success: false,
      message: 'Company code is required',
      requestId: req.requestId
    });
  }

  try {
    const query = `
      SELECT DISTINCT site_name 
      FROM sites_tbl 
      WHERE c_code = ?
      ORDER BY site_name ASC
    `;

    const [results] = await pool.query(query, [cCode]);

    return res.json({
      success: true,
      sites: results,
      requestId: req.requestId
    });

  } catch (err) {
    handleDatabaseError(err, req, res);
  }
});

// Follow-up API with enhanced error handling
app.post('/api/follow-up', async (req, res) => {
  const { leadId, userId, cCode, followupDate, followupTime, remarks, username } = req.body;

  if (!leadId || !userId || !cCode || !followupDate || !followupTime) {
    return res.status(400).json({
      success: false,
      message: 'Required fields are missing',
      requestId: req.requestId
    });
  }

  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();

    // Insert follow-up record
    const followupQuery = `
      INSERT INTO tbl_followups (
        leadid,
        followup_date,
        followup_time,
        status,
        remarks,
        done_by,
        done_by_id,
        created_at
      ) VALUES (?, ?, ?, 'Follow up', ?, ?, ?, NOW())
    `;

    await connection.query(followupQuery, [
      leadId,
      followupDate,
      followupTime,
      remarks || '',
      username,
      userId
    ]);

    // Update lead status and next date
    const updateLeadQuery = `
      UPDATE tbl_leads 
      SET status = 'Follow up', nextdate = ?
      WHERE leadid = ? AND c_code = ?
    `;

    await connection.query(updateLeadQuery, [
      followupDate,
      leadId,
      cCode
    ]);

    await connection.commit();

    return res.json({
      success: true,
      message: 'Follow-up scheduled successfully',
      requestId: req.requestId
    });

  } catch (err) {
    if (connection) {
      await connection.rollback();
    }
    handleDatabaseError(err, req, res);
  } finally {
    if (connection) {
      connection.release();
    }
  }
});

// Ready for Sale API with enhanced error handling
app.post('/api/ready-for-sale', async (req, res) => {
  const { leadId, cCode, comment } = req.body;

  if (!leadId || !cCode) {
    return res.status(400).json({
      success: false,
      message: 'Lead ID and Company Code are required',
      requestId: req.requestId
    });
  }

  try {
    const query = `
      UPDATE tbl_leads 
      SET status = 'Ready for sale', 
          reason = ?
      WHERE leadid = ? AND c_code = ?
    `;

    const [result] = await pool.query(query, [comment || 'Marked as ready for sale', leadId, cCode]);

    if (result.affectedRows === 0) {
      return res.status(404).json({
        success: false,
        message: 'Lead not found',
        requestId: req.requestId
      });
    }

    return res.json({
      success: true,
      message: 'Lead marked as Ready for Sale',
      requestId: req.requestId
    });

  } catch (err) {
    handleDatabaseError(err, req, res);
  }
});

// Meeting API with enhanced error handling
app.post('/api/schedule-meeting', async (req, res) => {
  const { leadId, userId, cCode, meetingDate, meetingTime, remarks, username } = req.body;

  if (!leadId || !userId || !cCode || !meetingDate || !meetingTime) {
    return res.status(400).json({
      success: false,
      message: 'Required fields are missing',
      requestId: req.requestId
    });
  }

  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();

    // Insert meeting record
    const meetingQuery = `
      INSERT INTO tbl_meetings (
        leadid,
        meeting_date,
        meeting_time,
        remarks,
        conducted_by,
        conducted_by_id,
        created_at
      ) VALUES (?, ?, ?, ?, ?, ?, NOW())
    `;

    await connection.query(meetingQuery, [
      leadId,
      meetingDate,
      meetingTime,
      remarks || '',
      username,
      userId
    ]);

    // Update lead status and next date
    const updateLeadQuery = `
      UPDATE tbl_leads 
      SET status = 'Meeting', nextdate = ?
      WHERE leadid = ? AND c_code = ?
    `;

    await connection.query(updateLeadQuery, [
      meetingDate,
      leadId,
      cCode
    ]);

    await connection.commit();

    return res.json({
      success: true,
      message: 'Meeting scheduled successfully',
      requestId: req.requestId
    });

  } catch (err) {
    if (connection) {
      await connection.rollback();
    }
    handleDatabaseError(err, req, res);
  } finally {
    if (connection) {
      connection.release();
    }
  }
});

// Disqualify API with enhanced error handling
app.post('/api/disqualify', async (req, res) => {
  const { leadId, cCode, reason } = req.body;

  if (!leadId || !cCode) {
    return res.status(400).json({
      success: false,
      message: 'Lead ID and Company Code are required',
      requestId: req.requestId
    });
  }

  try {
    const query = `
      UPDATE tbl_leads 
      SET status = 'Disqualified', 
          reason = ?
      WHERE leadid = ? AND c_code = ?
    `;

    const [result] = await pool.query(query, [reason || 'No reason provided', leadId, cCode]);

    if (result.affectedRows === 0) {
      return res.status(404).json({
        success: false,
        message: 'Lead not found',
        requestId: req.requestId
      });
    }

    return res.json({
      success: true,
      message: 'Lead disqualified successfully',
      requestId: req.requestId
    });

  } catch (err) {
    handleDatabaseError(err, req, res);
  }
});

// Health check endpoint
app.get('/', (req, res) => {
  res.send('✅ Node.js app is running on IIS!');
});

// Start Server
app.listen(port, () => {
  console.log(`✅ Server running on port ${port}`);
});