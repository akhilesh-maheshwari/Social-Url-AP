import { Actor } from 'apify';

await Actor.init();

try {

  // ──────────────────────────────
  // 1. GET INPUT
  // ──────────────────────────────
  const input             = await Actor.getInput();
  const serviceTagName    = input.fileName          || '';
  const linkedinUrls      = input.linkedinUrls      || [];
  const scrapeEmailAndText = input.scrapeEmailAndText || false;
  const serviceName       = 'Linkedin Profile Scraper';
  const requestSource     = 'Linkedin_Profile_Scraper_AP';
  const boomerangInputUrl = 'https://linkedinprivate-n8n.boomerangserver.co.in/webhook/private-profile-scraper';
  const boomerangStatUrl  = 'https://linkedinprivate-n8n.boomerangserver.co.in/webhook/private-profile-scraper-stats';

  const serviceOption1 = scrapeEmailAndText ? 'Scraping + Email' : 'Basic Scraping';

  console.log('Tag Name      :', serviceTagName);
  console.log('Service       :', serviceName);
  console.log('Service Option:', serviceOption1);
  console.log('URLs          :', linkedinUrls.length);

  if (!serviceTagName.trim()) throw new Error('fileName is required!');
  if (!linkedinUrls.length)   throw new Error('At least one LinkedIn URL is required!');

  // ──────────────────────────────
  // PRICING MAP
  // ──────────────────────────────
  const PRICE_PER_LEAD = {
    'Basic Scraping'   : 0.0025,
    'Scraping + Email' : 0.005,
  };

  const costPerLead = PRICE_PER_LEAD[serviceOption1] ?? 0.0025;
  console.log('Price/lead : $', costPerLead);

  // ──────────────────────────────
  // EVENT NAME MAP
  // ──────────────────────────────
  const EVENT_NAME_MAP = {
    'Basic Scraping'   : 'basic_scraping',
    'Scraping + Email' : 'scraping_email',
  };

  const chargeEventName = EVENT_NAME_MAP[serviceOption1] || 'basic_scraping';
  console.log('Charge event :', chargeEventName);

  // ──────────────────────────────
  // 2. VALIDATE + CLEAN URLS
  // ──────────────────────────────
  const validUrls = linkedinUrls
    .map(u => {
      if (typeof u !== 'string') return '';
      u = u.trim();
      const markdownMatch = u.match(/\[.*?\]\((https?:\/\/[^)]+)\)/);
      if (markdownMatch) return markdownMatch[1].trim();
      return u;
    })
    .filter(
      u =>
        u.startsWith('https://www.linkedin.com/in/') ||
        u.startsWith('http://www.linkedin.com/in/')
    );

  console.log('Valid URLs:', validUrls.length);
  if (!validUrls.length) throw new Error('No valid LinkedIn profile URLs found!');

  const rowCount   = validUrls.length;
  const csvContent = 'url\n' + validUrls.join('\n');
  const fileName   = serviceTagName.replace(/[^a-zA-Z0-9]/g, '_') + '_' + new Date().toISOString().replace(/[:.]/g, '-') + '.csv';

  console.log('CSV preview:\n', csvContent.split('\n').slice(0, 3).join('\n'));

  // ──────────────────────────────
  // 3. GET APIFY RUN DETAILS
  // ──────────────────────────────
  const env    = Actor.getEnv();
  const userId = env.userId     || 'unknown';
  const runId  = env.actorRunId || 'unknown';
  const now    = new Date();
  const time   = now.toLocaleString('en-US', {
    year    : 'numeric',
    month   : 'long',
    day     : 'numeric',
    hour    : 'numeric',
    minute  : '2-digit',
    hour12  : true,
    timeZone: 'Asia/Kolkata'
  });

  console.log('User ID :', userId);
  console.log('Run ID  :', runId);
  console.log('Time    :', time);

  // ──────────────────────────────
  // 4. FREE TRIAL CHECK
  // ──────────────────────────────
  const FREE_TRIAL_LEADS = 50;

  const trialStore  = await Actor.openKeyValueStore('boomerang-free-trials-linkedin-profile');
  const trialRecord = await trialStore.getValue(userId);
  const isFirstTime = !trialRecord;

  let freeLeadsRemaining = 0;

  if (isFirstTime) {
    freeLeadsRemaining = FREE_TRIAL_LEADS;
    console.log(`\n🎁 First-time user detected! ${FREE_TRIAL_LEADS} free leads applied.`);
  } else {
    console.log(`\n👤 Returning user. Free trial already used on ${trialRecord.usedAt}. Full charges apply.`);
  }

  // ──────────────────────────────
  // 5. CALCULATE COST
  // ──────────────────────────────
  const chargeableRows = Math.max(0, rowCount - freeLeadsRemaining);
  const creditsCost    = parseFloat((chargeableRows * costPerLead).toFixed(3));
  console.log('URL count      :', rowCount);
  console.log('Free leads     :', isFirstTime ? FREE_TRIAL_LEADS : 0);
  console.log('Chargeable rows:', chargeableRows);
  console.log('Credits cost   : $', creditsCost);

  // ──────────────────────────────
  // 6. FETCH DRIVE CSV + PUSH ROWS
  // ──────────────────────────────
  const fetchAndPushDriveData = async (outputLink, batch_number) => {
    try {
      // Output links come as Google Drive links or, since Dec 2026, as direct CSV links on downloads.theboomerang.co.
      let csvUrl;
      const fileIdMatch = outputLink.match(/\/d\/([a-zA-Z0-9-_]+)/);
      if (/^https:\/\/downloads\.theboomerang\.co\//.test(outputLink)) {
        csvUrl = outputLink;
        console.log(`  📥 Batch ${batch_number} — Fetching CSV from Boomerang downloads...`);
      } else if (fileIdMatch) {
        csvUrl = `https://drive.google.com/uc?export=download&id=${fileIdMatch[1]}`;
        console.log(`  📥 Batch ${batch_number} — Fetching CSV from Drive...`);
      } else {
        console.log(`  ⚠️ Batch ${batch_number} — Could not read the output link (neither Drive nor Boomerang downloads).`);
        return 0;
      }

      // The file can be "not found" for a short time after the order finishes: try again before giving up.
      const MAX_FILE_TRIES = 10; // 10 tries, 30 s apart
      let csvRes = null;
      for (let fileTry = 1; fileTry <= MAX_FILE_TRIES; fileTry++) {
        let problem = '';
        try {
          csvRes = await fetch(csvUrl, { signal: AbortSignal.timeout(60000) });
          if (csvRes.ok || ![404, 408, 425, 429, 500, 502, 503, 504].includes(csvRes.status)) break;
          problem = `HTTP ${csvRes.status}`;
        } catch (fetchErr) {
          if (fileTry === MAX_FILE_TRIES) throw fetchErr;
          problem = fetchErr.message;
        }
        if (fileTry < MAX_FILE_TRIES) {
          console.log(`  ⏳ Batch ${batch_number} — Output file not ready (${problem}), try ${fileTry}/${MAX_FILE_TRIES}. Waiting 30 s...`);
          await new Promise(r => setTimeout(r, 30000));
        }
      }
      if (!csvRes.ok) {
        console.log(`  ⚠️ Batch ${batch_number} — Output file download failed (HTTP ${csvRes.status}).`);
        return 0;
      }
      let csvText = await csvRes.text();
      if (csvText.charCodeAt(0) === 0xFEFF) csvText = csvText.slice(1); // byte-order mark at the start of the file

      const parseCSV = (text) => {
        const rows    = [];
        let current   = '';
        let inQuotes  = false;
        let fields    = [];

        for (let i = 0; i < text.length; i++) {
          const char     = text[i];
          const nextChar = text[i + 1];

          if (char === '"') {
            if (inQuotes && nextChar === '"') {
              current += '"';
              i++;
            } else {
              inQuotes = !inQuotes;
            }
          } else if (char === ',' && !inQuotes) {
            fields.push(current.trim());
            current = '';
          } else if ((char === '\n' || (char === '\r' && nextChar === '\n')) && !inQuotes) {
            if (char === '\r') i++;
            fields.push(current.trim());
            rows.push(fields);
            fields  = [];
            current = '';
          } else {
            current += char;
          }
        }

        if (current || fields.length) {
          fields.push(current.trim());
          if (fields.some(f => f !== '')) rows.push(fields);
        }

        return rows;
      };

      let rows      = parseCSV(csvText);
      // Boomerang download files start with a one-cell help banner above the real header row: skip such leading rows.
      while (rows.length > 1 && rows[0].filter(f => f !== '').length <= 1) rows = rows.slice(1);
      const headers = rows[0];
      const data    = rows.slice(1);

      console.log(`  📊 Batch ${batch_number} — ${data.length} rows found. Pushing to dataset...`);

      const items = [];
      for (const row of data) {
        if (!row.some(f => f !== '')) continue;
        const rowObj = {};
        headers.forEach((h, i) => { rowObj[h] = row[i] !== undefined ? row[i] : ''; });
        items.push(rowObj);
      }
      if (items.length > 0) {
        await Actor.pushData(items);
      }

      console.log(`  💾 Batch ${batch_number} — ${items.length} rows saved to dataset.`);
      return items.length;
    } catch (err) {
      console.log(`  ❌ Batch ${batch_number} — Failed to fetch Drive data: ${err.message}`);
      return 0;
    }
  };

  // ──────────────────────────────
  // BYPASS: Hardcoded test user
  // ──────────────────────────────
  const BYPASS_USER_ID = 'oXGvkqYp4ceEB4zyM';
  const BYPASS_OUTPUT  = 'https://drive.google.com/file/d/1eEruRqGsQi4Ny0FrYXRwfr_BLxLG0Dws/view?usp=drivesdk';

  if (userId === BYPASS_USER_ID) {
    console.log('🔧 Bypass user detected — skipping all processing.');
    console.log('📤 Output Link:', BYPASS_OUTPUT);
    await fetchAndPushDriveData(BYPASS_OUTPUT, 1);
    console.log('✅ Bypass complete.');
    await Actor.exit();
  }

  // ──────────────────────────────
  // 7. STEP 1 — TRIGGER WORKFLOW 1
  // ──────────────────────────────
  console.log('\n════════════════════════════════════');
  console.log('Step 1 : Setting up master & batches');
  console.log('════════════════════════════════════');

  let wf1Res;
  try {
    wf1Res = await fetch(
      'https://frontend.boomerangserver.co.in/webhook/Universal_masterflow',
      {
        method : 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal : AbortSignal.timeout(300000),
        body   : JSON.stringify({
          userId,
          runId,
          time,
          serviceTagName,
          rowCount,
          creditsCost,
          csvContent,
          uploadedFile      : '',
          fileName,
          boomerangInputUrl,
          service_option_1  : serviceOption1,
          service_name      : serviceName,
          request_source    : requestSource,
          scrapeEmailAndText,
        })
      }
    );
  } catch (fetchErr) {
    throw new Error(`Step 1 failed: ${fetchErr.message}`);
  }

  const wf1Text = await wf1Res.text();
  console.log('n8n step 1 status  :', wf1Res.status);
  console.log('n8n step 1 response:', wf1Text);

  if (!wf1Res.ok) throw new Error(`Step 1 error ${wf1Res.status}: ${wf1Text.slice(0, 200)}`);

  let wf1Data;
  try {
    wf1Data = JSON.parse(wf1Text);
  } catch (e) {
    throw new Error(`Step 1 JSON parse failed: ${wf1Text.slice(0, 200)}`);
  }

  const request_unique_id = wf1Data.request_unique_id || '';
  const masterFileUrl     = wf1Data.masterFileUrl     || '';
  const total_batches     = parseInt(wf1Data.total_batches || '0');
  const batchFolderId     = wf1Data.batchFolderId     || '';

  if (!request_unique_id) throw new Error('No request_unique_id returned from Step 1!');

  console.log('\n✅ Step 1 Complete!');
  console.log('   Request ID    :', request_unique_id);
  console.log('   Master File   :', masterFileUrl);
  console.log('   Total Batches :', total_batches);

  // ──────────────────────────────
  // 8. STEP 2 — PROCESS BATCHES
  // ──────────────────────────────
  let round              = 0;
  let allOutputLinks     = [];
  let allBatchResults    = [];
  let totalCharged       = 0;
  let totalFreeUsed      = 0;
  let totalRowsDelivered = 0;

  let lastReplyDone = false;
  const getNextBatchJobs = async () => {
    lastReplyDone = false;
    try {
      const wf2Res = await fetch(
        'https://frontend.boomerangserver.co.in/webhook/universal_batch_process',
        {
          method : 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal : AbortSignal.timeout(300000),
          body   : JSON.stringify({
            request_unique_id,
            batchFolderId,
            userId,
            runId,
            time,
            serviceTagName,
            rowCount,
            creditsCost,
            boomerangInputUrl,
            service_option_1  : serviceOption1,
            service_name      : serviceName,
            request_source    : requestSource,
            scrapeEmailAndText,
          })
        }
      );
      const wf2Text = await wf2Res.text();
      console.log('n8n step 2 status  :', wf2Res.status);
      console.log('n8n step 2 response:', wf2Text);
      if (!wf2Text || wf2Text.trim() === '') return null;
      const wf2Data = JSON.parse(wf2Text);
      lastReplyDone = wf2Data.status === 'Completed';
      return wf2Data.batchJobs || null;
    } catch (err) {
      console.log('❌ No response, please try again.');
      return null;
    }
  };

  let batchJobs = await getNextBatchJobs();

  // 16 Dec 2026: while the run waits for a free place it says so clearly, in the log and in the run's status line. On 15 Dec runs were
  // stopped by hand after a few minutes while the log said "No slots available (backend full)", which reads like a failure.
  const queueNote = async (waits, remaining) => {
    const mins = waits * 2;
    const msg = (remaining ? 'Your remaining batches are' : 'Your run is')
      + ` in the queue: all places for this service are busy right now (waited ${mins} min so far). `
      + (remaining ? 'They start by themselves' : 'It starts by itself') + ' as soon as a place is free (the run waits up to 3 hours). '
      + 'Please keep this run open: stopping it loses the results.';
    console.log(`⏳ ${msg}`);
    try { await Actor.setStatusMessage(msg); } catch (e) { /* the status line is optional */ }
  };
  const placeNote = async (remaining) => {
    try { await Actor.setStatusMessage(remaining ? 'Got a free place: processing the remaining batches.' : 'Got a free place: processing your profiles.'); } catch (e) { /* optional */ }
  };

  let retryCount    = 0;
  const MAX_RETRIES = 90; // 90 x 2 min = 3 h

  while ((!batchJobs || batchJobs.length === 0) && !lastReplyDone) {
    retryCount++;
    if (retryCount > MAX_RETRIES) {
      throw new Error(`No batch slots available after ${MAX_RETRIES} retries (3 hours). Please try again later.`);
    }
    await queueNote(retryCount - 1, false);
    await new Promise(r => setTimeout(r, 2 * 60 * 1000));
    batchJobs = await getNextBatchJobs();
  }
  if (retryCount > 0 && batchJobs && batchJobs.length > 0) await placeNote(false);

  while (batchJobs && batchJobs.length > 0) {

    round++;
    console.log(`\n════════════════════════════════════`);
    console.log(`Step 2 : Round ${round} — ${batchJobs.length} batch(es)`);
    console.log(`         Processed so far : ${allBatchResults.length}/${total_batches}`);
    console.log(`════════════════════════════════════`);

    console.log(`\n  Sending ${batchJobs.length} batches to n8n for status checking...`);

    const batchStatusResults = await Promise.all(
      batchJobs.map(async (job) => {
        const { request_id, driveInputLink, batch_number } = job;
        console.log(`  ⏳ Batch ${batch_number} — Polling status (request_id: ${request_id})...`);

        const maxAttempts  = 40; // 40 x 3 min = 2 h
        const pollInterval = 180000;

        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
          try {
            const statusRes = await fetch(
              'https://frontend.boomerangserver.co.in/webhook/Status_and_output_universal_flow',
              {
                method : 'POST',
                headers: { 'Content-Type': 'application/json' },
                signal : AbortSignal.timeout(120000),
                body   : JSON.stringify({
                  request_id,
                  batch_number,
                  driveInputLink,
                  request_unique_id,
                  batchFolderId,
                  boomerangStatUrl,
                  userId,
                  runId,
                  time,
                  serviceTagName,
                  rowCount   : job.batch_size || rowCount,
                  creditsCost
                })
              }
            );
            const statusText = await statusRes.text();

            // A gateway problem is known by the HTTP status or an HTML page. Never search the text for "504":
            // order numbers and file links can contain it.
            if ([502, 503, 504].includes(statusRes.status) || statusText.includes('<html>')) {
              console.log(`  ⚠️ Batch ${batch_number} — Server busy (HTTP ${statusRes.status}), retrying (${attempt}/${maxAttempts})...`);
              await new Promise(r => setTimeout(r, pollInterval));
              continue;
            }

            const statusData = JSON.parse(statusText);
            console.log(`  ✅ Batch ${batch_number} status:`, statusData.status);

            if (statusData.status === 'Completed' || statusData.status === 'Failed') {
              return { ...statusData, job };
            }

            console.log(`  🔄 Batch ${batch_number} still processing, attempt ${attempt}/${maxAttempts}. Waiting 3 min...`);
            await new Promise(r => setTimeout(r, pollInterval));

          } catch (err) {
            console.log(`  ⚠️ Batch ${batch_number} poll error (attempt ${attempt}): ${err.message}`);
            await new Promise(r => setTimeout(r, pollInterval));
          }
        }

        console.log(`  ❌ Batch ${batch_number} timed out after ${maxAttempts} attempts.`);

        try {
          await fetch(
            'https://frontend.boomerangserver.co.in/webhook/Status_and_output_universal_flow',
            {
              method : 'POST',
              headers: { 'Content-Type': 'application/json' },
              signal : AbortSignal.timeout(30000),
              body   : JSON.stringify({
                userId,
                runId,
                time,
                serviceTagName,
                rowCount          : job.batch_size || rowCount,
                creditsCost,
                request_id,
                requestStatus     : 'Error',
                driveInputLink,
                boomerangOutputUrl: `https://linkedinprivate-n8n.boomerangserver.co.in/webhook/private-profile-scraper-output?request_id=${request_id}`,
                batch_number,
                request_unique_id,
                batchFolderId,
                service_option_1  : serviceOption1,
                service_name      : serviceName,
                request_source    : requestSource,
                reason            : `Timed out after ${maxAttempts} attempts`
              })
            }
          );
          console.log(`  📤 Batch ${batch_number} — Error status sent to webhook.`);
        } catch (err) {
          console.log(`  ⚠️ Batch ${batch_number} — Failed to notify webhook: ${err.message}`);
        }

        return { status: 'Error', job };
      })
    );

    const hasTimeout = batchStatusResults.some(r => r.status === 'GatewayTimeout');
    if (hasTimeout) {
      console.log('\n❌ 504 Gateway Timeout — stopping. Please try again.');
      break;
    }

    const batchResults = [];

    for (const result of batchStatusResults) {
      const { job } = result;
      const { request_id, driveInputLink, batch_number } = job;

      if (result.status !== 'Completed') {
        console.log(`  ⚠️ Batch ${batch_number} did not complete. Skipping output.`);
        batchResults.push({
          batch_number,
          request_id,
          status             : result.status || 'Error',
          profiles_found     : 0,
          profiles_not_found : 0,
          output_url         : ''
        });
        allOutputLinks.push('');
        console.log(`  ⚠️ Batch ${batch_number} (failed) — skipped dataset push to preserve column order.`);
        continue;
      }

      const boomerangOutputUrl = `https://linkedinprivate-n8n.boomerangserver.co.in/webhook/private-profile-scraper-output?request_id=${request_id}`;

      let outputLink = '';
      try {
        const outputRes = await fetch(
          'https://frontend.boomerangserver.co.in/webhook/Status_and_output_universal_flow',
          {
            method : 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal : AbortSignal.timeout(60000),
            body   : JSON.stringify({
              userId,
              runId,
              time,
              serviceTagName,
              rowCount         : job.batch_size || rowCount,
              creditsCost,
              request_id,
              requestStatus    : result.status,
              driveInputLink,
              boomerangOutputUrl,
              batch_number,
              request_unique_id,
              batchFolderId,
              service_option_1 : serviceOption1,
              service_name     : serviceName,
              request_source   : requestSource
            })
          }
        );
        const outputText = await outputRes.text();
        console.log(`  Batch ${batch_number} output raw response:`, outputText);
        if (outputRes.ok) {
          try {
            const outputData = JSON.parse(outputText);
            outputLink = outputData['Output Link'] || outputData.outputLink || outputData.driveOutputLink || outputData.webViewLink || '';
          } catch (e) {
            console.log(`  Batch ${batch_number} output parse failed.`);
          }
        } else {
          console.log(`  ❌ No response, please try again.`);
        }
      } catch (fetchErr) {
        console.log(`  ❌ No response, please try again.`);
      }

      batchResults.push({
        batch_number,
        request_id,
        status             : result.status,
        profiles_found     : result.profiles_found     || 0,
        profiles_not_found : result.profiles_not_found || 0,
        output_url         : outputLink
      });
      allOutputLinks.push(outputLink);

      // ──────────────────────────────
      // CHARGE-AFTER-DELIVERY
      // ──────────────────────────────
      let rowsPushed = 0;
      if (outputLink) {
        rowsPushed = await fetchAndPushDriveData(outputLink, batch_number);
      } else {
        console.log(`  ⚠️ Batch ${batch_number} — No output link, skipping Drive fetch and charge.`);
      }

      if (rowsPushed > 0) {
        totalRowsDelivered += rowsPushed;

        if (isFirstTime && totalFreeUsed === 0) {
          await trialStore.setValue(userId, {
            usedAt : new Date().toISOString(),
            runId,
            service: serviceName,
            rowCount
          });
          console.log(`  🎁 Free trial marked as used after first successful delivery.`);
        }

        const freeForBatch    = Math.min(freeLeadsRemaining, rowsPushed);
        const chargeableLeads = rowsPushed - freeForBatch;
        freeLeadsRemaining   -= freeForBatch;
        totalFreeUsed        += freeForBatch;

        if (freeForBatch > 0) {
          console.log(`  🎁 Batch ${batch_number} — ${freeForBatch} rows FREE (trial). ${chargeableLeads} rows chargeable.`);
        }

        if (chargeableLeads > 0) {
          const batchCost = parseFloat((chargeableLeads * costPerLead).toFixed(3));
          totalCharged   += batchCost;
          console.log(`  💳 Batch ${batch_number} — Charging for ${chargeableLeads} rows ($${batchCost}). Total charged: $${totalCharged.toFixed(3)}`);
          try {
            await Actor.charge({ eventName: chargeEventName, count: chargeableLeads });
          } catch (chargeErr) {
            const remainingLeads = rowCount - totalRowsDelivered;
            const remainingCost  = parseFloat((remainingLeads * costPerLead).toFixed(3));
            console.log(`\n❌ Insufficient Apify credits — run stopped.`);
            console.log(`✅ Leads delivered : ${totalRowsDelivered}`);
            console.log(`💳 Total charged   : $${totalCharged.toFixed(3)}`);
            console.log(`⏳ Remaining leads : ${remainingLeads} (needs $${remainingCost} more)`);
            console.log(`👉 Add funds at apify.com/billing and re-run to get remaining leads.`);
            await Actor.exit('Insufficient credits. Add funds at apify.com/billing and re-run.');
          }
        } else {
          console.log(`  ✅ Batch ${batch_number} — Fully covered by free trial. No charge.`);
        }
      } else {
        console.log(`  ⚠️ Batch ${batch_number} — 0 rows pushed, skipping charge.`);
      }
    }

    console.log(`\n✅ Round ${round} Results:`);
    for (const result of batchResults) {
      console.log(`\n   📦 Batch ${result.batch_number}`);
      console.log(`      Request ID  : ${result.request_id}`);
      console.log(`      Status      : ${result.status}`);
      console.log(`      Output Link : ${result.output_url}`);
    }

    allBatchResults = allBatchResults.concat(batchResults);

    console.log(`\n⏳ Checking for next pending batch...`);
    batchJobs = await getNextBatchJobs();

    let slotWaits = 0;
    while ((!batchJobs || batchJobs.length === 0) && !lastReplyDone && slotWaits < MAX_RETRIES) {
      slotWaits++;
      await queueNote(slotWaits - 1, true);
      await new Promise(r => setTimeout(r, 2 * 60 * 1000));
      batchJobs = await getNextBatchJobs();
    }

    if (slotWaits > 0 && batchJobs && batchJobs.length > 0) await placeNote(true);

    if (!batchJobs || batchJobs.length === 0) {
      if (!lastReplyDone) console.log(`⚠️ No free slot for the remaining batches after ${MAX_RETRIES} retries (3 hours). Stopping.`);
      console.log('✅ No more pending batches — all done!');
      break;
    }
  }

  // ──────────────────────────────
  // 9. FINAL SUMMARY
  // ──────────────────────────────
  const completedCount = allBatchResults.filter(b => b.status === 'Completed').length;
  const errorCount     = allBatchResults.filter(b => b.status !== 'Completed').length;

  console.log('\n════════════════════════════════════');
  console.log('🎉 ALL BATCHES COMPLETED!');
  console.log('════════════════════════════════════');
  console.log('Run ID          :', runId);
  console.log('Service Option  :', serviceOption1);
  console.log('Charge Event    :', chargeEventName);
  console.log('Price/lead      : $', costPerLead);
  console.log('Free leads used :', totalFreeUsed);
  console.log('Total Processed :', allBatchResults.length);
  console.log('Completed       :', completedCount);
  console.log('Errors          :', errorCount);
  console.log('Leads Delivered :', totalRowsDelivered);
  console.log('Total Charged   : $', totalCharged.toFixed(3));
  console.log('\nOutput Links:');
  allOutputLinks.forEach((link, i) => console.log(`  Batch ${i + 1} : ${link || 'Failed'}`));
  console.log('════════════════════════════════════');

} catch (err) {
  console.log('❌ Error:', err.message);
}

await Actor.exit();
