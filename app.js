/* StegoVault UI Controller */
(() => {
  const $ = (id) => document.getElementById(id);

  let hideImgData = null;
  let revealImgData = null;
  let lastOriginalData = null;
  let lastStegoData = null;
  let toastTimer = null;

  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
  }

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

  document.querySelectorAll('.eye-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const input = $(btn.dataset.target);
      input.type = input.type === 'password' ? 'text' : 'password';
    });
  });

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

  function loadImageFile(file, onLoaded) {
    if (!file || !file.type.startsWith('image/')) {
      showToast('Please select a valid image file.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, 0, 0);
        const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        onLoaded(imgData, reader.result);
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  }

  function wireDropzone(zoneId, inputId, handler) {
    const zone = $(zoneId);
    const input = $(inputId);
    input.addEventListener('change', (e) => {
      if (e.target.files[0]) loadImageFile(e.target.files[0], handler);
    });
    zone.addEventListener('dragover', (e) => {
      e.preventDefault();
      zone.classList.add('dragover');
    });
    zone.addEventListener('dragleave', () => zone.classList.remove('dragover'));
    zone.addEventListener('drop', (e) => {
      e.preventDefault();
      zone.classList.remove('dragover');
      if (e.dataTransfer.files[0]) loadImageFile(e.dataTransfer.files[0], handler);
    });
  }

  function updateCapacityMeter() {
    if (!hideImgData) return;
    const maxBytes = StegoEngine.maxBytesForPixels(hideImgData.width, hideImgData.height);
    const usedBytes = new TextEncoder().encode($('secretMsg').value).length;
    const pct = maxBytes ? Math.min(100, (usedBytes / maxBytes) * 100) : 100;
    $('imgDimLabel').textContent = `${hideImgData.width} × ${hideImgData.height} px`;
    $('capLabel').textContent = `${usedBytes.toLocaleString()} / ${maxBytes.toLocaleString()} bytes`;
    const fill = $('capFill');
    fill.style.width = `${pct}%`;
    fill.style.background = usedBytes > maxBytes ? '#ef4444' : 'linear-gradient(90deg, #10b981, #34d399)';
  }

  $('secretMsg').addEventListener('input', updateCapacityMeter);

  function setHideImage(imgData, dataUrl) {
    hideImgData = imgData;
    $('hideDropEmpty').classList.add('hidden');
    const prev = $('hidePreview');
    prev.src = dataUrl;
    prev.classList.remove('hidden');
    $('capacityBox').classList.remove('hidden');
    $('encodeResult').classList.add('hidden');
    updateCapacityMeter();
  }

  wireDropzone('hideDropzone', 'hideFile', setHideImage);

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
    btn.textContent = 'Encrypting & Embedding...';

    try {
      const packet = await StegoEngine.encryptPayload(msg, pass, expTs);
      const res = StegoEngine.embedPacketInImageData(hideImgData, packet);

      const outCanvas = document.createElement('canvas');
      outCanvas.width = res.imageData.width;
      outCanvas.height = res.imageData.height;
      outCanvas.getContext('2d').putImageData(res.imageData, 0, 0);
      const stegoUrl = outCanvas.toDataURL('image/png');

      lastOriginalData = hideImgData;
      lastStegoData = res.imageData;

      const dl = $('btnDownloadStego');
      dl.href = stegoUrl;
      dl.download = `stegovault_${Date.now()}.png`;

      const pctChanged = ((res.changedChannels / res.totalChannels) * 100).toFixed(3);
      $('encodeStats').textContent = `${packet.length} bytes sealed · ${res.bitsWritten.toLocaleString()} bits · ${pctChanged}% channels shifted (±1 LSB)`;
      $('encodeResult').classList.remove('hidden');

      renderInspector(lastOriginalData, lastStegoData, pctChanged);
      showToast('Secret invisibly hidden in PNG!');
    } catch (err) {
      showToast(err.message || 'Encoding failed.');
    } finally {
      btn.disabled = false;
      btn.innerHTML = '<span>🔐 Encrypt & Hide Inside Photo</span>';
    }
  });

  $('btnSendInspect').addEventListener('click', () => switchTab('inspect'));

  wireDropzone('revealDropzone', 'revealFile', (imgData, dataUrl) => {
    revealImgData = imgData;
    $('revealDropEmpty').classList.add('hidden');
    const prev = $('revealPreview');
    prev.src = dataUrl;
    prev.classList.remove('hidden');
    $('revealOutput').classList.add('hidden');
    $('revealError').classList.add('hidden');
  });

  $('btnDecode').addEventListener('click', async () => {
    const pass = $('revealPass').value;
    if (!revealImgData) return showToast('Drop a Stego PNG first.');
    if (!pass) return showToast('Enter the decryption password.');

    $('revealOutput').classList.add('hidden');
    $('revealError').classList.add('hidden');
    const btn = $('btnDecode');
    btn.disabled = true;
    btn.textContent = 'Extracting & Decrypting...';

    try {
      const packet = StegoEngine.extractPacketFromImageData(revealImgData);
      const parsed = await StegoEngine.decryptPayload(packet, pass);
      $('revealedText').textContent = parsed.msg;
      const created = parsed.ts ? new Date(parsed.ts).toLocaleString() : '';
      const expNote = parsed.exp ? ` · Expires ${new Date(parsed.exp).toLocaleString()}` : '';
      $('revealTime').textContent = `Sealed ${created}${expNote}`;
      $('revealOutput').classList.remove('hidden');
      showToast('Secret unlocked!');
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

  function renderInspector(origData, stegoData, pctChanged) {
    $('inspectEmpty').classList.add('hidden');
    $('inspectBody').classList.remove('hidden');
    $('inspectSummary').textContent = `${stegoData.width}×${stegoData.height} px · ${pctChanged}% channels modified (±1 LSB)`;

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
