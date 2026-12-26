/* StegoVault v2 UI Controller — Unlimited-MB Blob Loader & Lossless PNG Exporter */
(() => {
  const $ = (id) => document.getElementById(id);

  let hideImgData = null;
  let revealImgData = null;
  let lastOriginalData = null;
  let lastStegoData = null;
  let lastStegoBlobUrl = null;
  let hidePreviewUrl = null;
  let revealPreviewUrl = null;
  let toastTimer = null;

  // Max safe canvas pixels for carrier encoding on mobile/desktop browsers (~12MP)
  const MAX_HIDE_PIXELS = 12000000;

  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 3200);
  }

  // Tab switching
  document.querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  function switchTab(name) {
    document.querySelectorAll('.tab').forEach((t) => {
      const on = t.dataset.tab === name;
      t.classList.toggle('active', on);
      t.setAttribute('aria-selected', String(on));
    });
    document.querySelectorAll('.panel').forEach((p) => {
      p.classList.toggle('active', p.id === `panel-${name}`);
    });
  }

  // Password eye toggles
  document.querySelectorAll('.eye-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const input = $(btn.dataset.target);
      input.type = input.type === 'password' ? 'text' : 'password';
    });
  });

  // Password strength meter
  $('hidePass').addEventListener('input', (e) => {
    const val = e.target.value;
    let score = 0;
    if (val.length >= 6) score++;
    if (val.length >= 10) score++;
    if (/[A-Z]/.test(val) && /[a-z]/.test(val)) score++;
    if (/\d/.test(val)) score++;
    if (/[^A-Za-z0-9]/.test(val)) score++;

    const fill = $('passStrengthFill');
    const txt = $('passStrengthText');
    const widths = ['0%', '22%', '45%', '68%', '86%', '100%'];
    const colors = ['transparent', '#ef4444', '#f97316', '#eab308', '#22c55e', '#10b981'];
    const labels = ['Enter password', 'Weak', 'Fair', 'Good', 'Strong', 'Vault-Grade'];
    fill.style.width = widths[score];
    fill.style.background = colors[score];
    txt.textContent = labels[score];
  });

  function isLikelyImage(file) {
    if (!file) return false;
    if (file.type && file.type.startsWith('image/')) return true;
    const ext = (file.name || '').toLowerCase();
    return /\.(png|jpe?g|webp|gif|bmp|avif|ico|jfif)$/.test(ext) || !file.type;
  }

  // Memory-safe loader supporting huge multi-MB photos (JPG, PNG, WebP, AVIF, ChatGPT PNGs, camera RAW-scale JPGs)
  async function loadImageFile(file, isHideMode, onLoaded) {
    if (!isLikelyImage(file)) {
      showToast('Please select a valid photo (PNG, JPG, WebP, AVIF).');
      return;
    }

    const sizeMB = (file.size / (1024 * 1024)).toFixed(1);
    showToast(`Loading ${sizeMB} MB photo...`);

    const objUrl = URL.createObjectURL(file);
    try {
      let source = null;
      let natW = 0;
      let natH = 0;

      if (typeof createImageBitmap === 'function') {
        try {
          // Preserve exact lossless pixel values (no color-space/premultiply alteration on reveal)
          const bmp = await createImageBitmap(file, {
            premultiplyAlpha: 'none',
            colorSpaceConversion: 'none'
          });
          source = bmp;
          natW = bmp.width;
          natH = bmp.height;
        } catch {
          source = null;
        }
      }

      if (!source) {
        const img = await new Promise((resolve, reject) => {
          const el = new Image();
          el.onload = () => resolve(el);
          el.onerror = () => reject(new Error('Could not decode this photo format in browser.'));
          el.src = objUrl;
        });
        source = img;
        natW = img.naturalWidth;
        natH = img.naturalHeight;
      }

      if (!natW || !natH) {
        throw new Error('Image dimensions could not be read.');
      }

      let targetW = natW;
      let targetH = natH;
      let scaledNote = '';

      // Only auto-fit ultra-huge carrier photos in Hide mode so mobile RAM never crashes;
      // Reveal mode NEVER resizes so hidden pixel bits remain 100% intact.
      if (isHideMode && natW * natH > MAX_HIDE_PIXELS) {
        const scale = Math.sqrt(MAX_HIDE_PIXELS / (natW * natH));
        targetW = Math.max(1, Math.floor(natW * scale));
        targetH = Math.max(1, Math.floor(natH * scale));
        scaledNote = ` (auto-fitted from ${natW}×${natH} for fast mobile export)`;
      }

      const canvas = document.createElement('canvas');
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(source, 0, 0, targetW, targetH);

      if (source && typeof source.close === 'function') {
        source.close();
      }

      const imgData = ctx.getImageData(0, 0, targetW, targetH);
      onLoaded(imgData, objUrl, sizeMB, scaledNote);
    } catch (err) {
      URL.revokeObjectURL(objUrl);
      showToast(err.message || 'Failed to load photo. Try PNG, JPG, or WebP.');
    }
  }

  function wireDropzone(zoneId, inputId, isHideMode, handler) {
    const zone = $(zoneId);
    const input = $(inputId);
    input.addEventListener('change', (e) => {
      const f = e.target.files && e.target.files[0];
      if (f) loadImageFile(f, isHideMode, handler);
      input.value = '';
    });
    zone.addEventListener('dragover', (e) => {
      e.preventDefault();
      zone.classList.add('dragover');
    });
    zone.addEventListener('dragleave', () => zone.classList.remove('dragover'));
    zone.addEventListener('drop', (e) => {
      e.preventDefault();
      zone.classList.remove('dragover');
      const f = e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) loadImageFile(f, isHideMode, handler);
    });
  }

  function updateCapacityMeter() {
    if (!hideImgData) return;
    const maxBytes = StegoEngine.maxBytesForImageData(hideImgData);
    const usedBytes = new TextEncoder().encode($('secretMsg').value).length;
    const pct = maxBytes ? Math.min(100, (usedBytes / maxBytes) * 100) : 100;
    $('imgDimLabel').textContent = `${hideImgData.width} × ${hideImgData.height} px`;
    $('capLabel').textContent = `${usedBytes.toLocaleString()} / ${maxBytes.toLocaleString()} bytes`;
    const fill = $('capFill');
    fill.style.width = `${pct}%`;
    fill.style.background = usedBytes > maxBytes ? '#ef4444' : 'linear-gradient(90deg, #10b981, #34d399)';
  }

  $('secretMsg').addEventListener('input', updateCapacityMeter);

  function setHideImage(imgData, previewUrl, sizeMB = '', scaledNote = '') {
    if (hidePreviewUrl && hidePreviewUrl.startsWith('blob:')) {
      URL.revokeObjectURL(hidePreviewUrl);
    }
    hidePreviewUrl = previewUrl;
    hideImgData = imgData;
    $('hideDropEmpty').classList.add('hidden');
    const prev = $('hidePreview');
    prev.src = previewUrl;
    prev.classList.remove('hidden');
    $('capacityBox').classList.remove('hidden');
    $('encodeResult').classList.add('hidden');
    updateCapacityMeter();
    if (sizeMB) {
      showToast(`Photo ready (${sizeMB} MB)${scaledNote}`);
    }
  }

  wireDropzone('hideDropzone', 'hideFile', true, setHideImage);

  // Built-in rich procedural Sample Photo generator so users can test in 1 click
  $('btnSampleImg').addEventListener('click', () => {
    const c = document.createElement('canvas');
    c.width = 720;
    c.height = 480;
    const ctx = c.getContext('2d');
    const grad = ctx.createLinearGradient(0, 0, 720, 480);
    grad.addColorStop(0, '#0f172a');
    grad.addColorStop(0.5, '#134e4a');
    grad.addColorStop(1, '#1e1b4b');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 720, 480);

    for (let i = 0; i < 42; i++) {
      ctx.beginPath();
      ctx.arc((i * 97) % 720, (i * 61) % 480, 14 + (i % 5) * 12, 0, Math.PI * 2);
      ctx.fillStyle = i % 2 === 0 ? 'rgba(52, 211, 153, 0.14)' : 'rgba(99, 102, 241, 0.14)';
      ctx.fill();
    }
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.font = '600 28px Inter, sans-serif';
    ctx.fillText('Arrah Dusk — Sample Carrier', 44, 424);

    const imgData = ctx.getImageData(0, 0, c.width, c.height);
    setHideImage(imgData, c.toDataURL('image/png'));
    showToast('Sample photo loaded!');
  });

  // Encode flow (Blob-based lossless PNG export for any file size)
  $('btnEncode').addEventListener('click', async () => {
    const msg = $('secretMsg').value;
    const pass = $('hidePass').value;
    if (!hideImgData) return showToast('Select a carrier photo first.');
    if (!msg.trim()) return showToast('Write a secret message to hide.');
    if (pass.length < 4) return showToast('Use at least a 4-character password.');

    const expRaw = $('expiryInput').value;
    const expTs = expRaw ? new Date(expRaw).getTime() : null;
    if (expTs && expTs <= Date.now()) {
      return showToast('Expiry time must be in the future.');
    }

    const btn = $('btnEncode');
    btn.disabled = true;
    btn.textContent = 'Encrypting (600k PBKDF2 + AAD)...';

    try {
      const packet = await StegoEngine.encryptPayload(msg, pass, expTs);
      const res = await StegoEngine.embedPacketInImageData(hideImgData, packet, pass);

      const outCanvas = document.createElement('canvas');
      outCanvas.width = res.imageData.width;
      outCanvas.height = res.imageData.height;
      outCanvas.getContext('2d').putImageData(res.imageData, 0, 0);

      const blob = await new Promise((resolve, reject) => {
        outCanvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG export failed.'))), 'image/png');
      });

      if (lastStegoBlobUrl) URL.revokeObjectURL(lastStegoBlobUrl);
      lastStegoBlobUrl = URL.createObjectURL(blob);

      lastOriginalData = hideImgData;
      lastStegoData = res.imageData;

      const dl = $('btnDownloadStego');
      dl.href = lastStegoBlobUrl;
      dl.download = `stegovault_v2_${Date.now()}.png`;

      const pctChanged = ((res.changedChannels / res.totalChannels) * 100).toFixed(3);
      const outMB = (blob.size / (1024 * 1024)).toFixed(2);
      $('encodeStats').textContent = `SV02 · ${packet.length}B sealed (AAD) · ${res.bitsWritten.toLocaleString()} keyed bits · ${pctChanged}% shifted · ${outMB} MB PNG`;
      $('encodeResult').classList.remove('hidden');

      renderInspector(lastOriginalData, lastStegoData, pctChanged);
      showToast('Secret invisibly sealed with StegoVault v2!');
    } catch (err) {
      showToast(err.message || 'Encoding failed.');
    } finally {
      btn.disabled = false;
      btn.innerHTML = '<span>🔐 Encrypt & Hide Inside Photo</span>';
    }
  });

  $('btnSendInspect').addEventListener('click', () => switchTab('inspect'));

  // Reveal flow
  wireDropzone('revealDropzone', 'revealFile', false, (imgData, previewUrl, sizeMB) => {
    if (revealPreviewUrl && revealPreviewUrl.startsWith('blob:')) {
      URL.revokeObjectURL(revealPreviewUrl);
    }
    revealPreviewUrl = previewUrl;
    revealImgData = imgData;
    $('revealDropEmpty').classList.add('hidden');
    const prev = $('revealPreview');
    prev.src = previewUrl;
    prev.classList.remove('hidden');
    $('revealOutput').classList.add('hidden');
    $('revealError').classList.add('hidden');
    if (sizeMB) showToast(`Stego PNG loaded (${sizeMB} MB)`);
  });

  $('btnDecode').addEventListener('click', async () => {
    const pass = $('revealPass').value;
    if (!revealImgData) return showToast('Drop a Stego PNG first.');
    if (!pass) return showToast('Enter the decryption password.');

    $('revealOutput').classList.add('hidden');
    $('revealError').classList.add('hidden');
    const btn = $('btnDecode');
    btn.disabled = true;
    btn.textContent = 'Verifying AAD & Decrypting...';

    try {
      const parsed = await StegoEngine.extractAndDecrypt(revealImgData, pass);
      $('revealedText').textContent = parsed.msg;
      const verTag = parsed.v === 2 ? 'v2 Hardened (AAD)' : 'v1 Legacy';
      const created = parsed.ts ? new Date(parsed.ts).toLocaleString() : '';
      const expNote = parsed.exp ? ` · Local Expiry ${new Date(parsed.exp).toLocaleString()}` : '';
      $('revealTime').textContent = `${verTag} · Sealed ${created}${expNote}`;
      $('revealOutput').classList.remove('hidden');
      showToast('Secret verified & unlocked!');
    } catch (err) {
      const errBox = $('revealError');
      errBox.textContent = `✕ ${err.message || 'Failed to decrypt.'}`;
      errBox.classList.remove('hidden');
    } finally {
      btn.disabled = false;
      btn.innerHTML = '<span>🔓 Extract & Decrypt Secret</span>';
    }
  });

  $('btnCopySecret').addEventListener('click', () => {
    const txt = $('revealedText').textContent;
    if (!txt) return;
    navigator.clipboard.writeText(txt).then(() => showToast('✓ Secret copied to clipboard!'));
  });

  // Pixel Inspector rendering
  function renderInspector(origData, stegoData, pctChanged) {
    $('inspectEmpty').classList.add('hidden');
    $('inspectBody').classList.remove('hidden');
    $('inspectSummary').textContent = `${stegoData.width}×${stegoData.height} px · ${pctChanged}% keyed channels modified (±1 LSB)`;

    const drawTo = (id, data) => {
      const c = $(id);
      c.width = data.width;
      c.height = data.height;
      c.getContext('2d').putImageData(data, 0, 0);
    };

    drawTo('canvasOriginal', origData);
    drawTo('canvasStego', stegoData);
    drawTo('canvasHeatmap', StegoEngine.buildLsbHeatmap(stegoData));
  }

  $('compareSlider').addEventListener('input', (e) => {
    const v = `${e.target.value}%`;
    $('compareOverlay').style.width = v;
    $('compareDivider').style.left = v;
  });
})();
