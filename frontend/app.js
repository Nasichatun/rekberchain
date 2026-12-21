// ===== Konfigurasi =====
const CFG = window.APP_CONFIG || {};
const EXPLORER = 'https://sepolia.etherscan.io';

const ABI = [
  'function owner() view returns (address)',
  'function feeBps() view returns (uint16)',
  'function orderCount() view returns (uint256)',
  'function pendingWithdrawals(address) view returns (uint256)',
  'function getOrder(uint256 id) view returns (tuple(uint256 id, address buyer, address seller, uint256 amount, uint16 feeBps, uint8 status, uint64 createdAt, uint64 shipDeadline, uint64 shippedAt, uint64 confirmWindow, string title, string specCid, string proofCid, string disputeCid))',
  'function getBuyerOrders(address account) view returns (uint256[])',
  'function getSellerOrders(address account) view returns (uint256[])',
  'function createOrder(address seller, string title, string specCid, uint64 shipWindow, uint64 confirmWindow) payable returns (uint256)',
  'function markShipped(uint256 id, string proofCid)',
  'function confirmReceived(uint256 id)',
  'function openDispute(uint256 id, string disputeCid)',
  'function refundIfNotShipped(uint256 id)',
  'function claimAfterTimeout(uint256 id)',
  'function resolveDispute(uint256 id, bool releaseToSeller)',
  'function withdraw()',
  'event OrderCreated(uint256 indexed id, address indexed buyer, address indexed seller, uint256 amount, string specCid)',
  'event OrderShipped(uint256 indexed id, string proofCid)',
  'event OrderCompleted(uint256 indexed id, address indexed seller, uint256 payout, uint256 fee)',
  'event OrderRefunded(uint256 indexed id, address indexed buyer, uint256 amount)',
  'event DisputeOpened(uint256 indexed id, string disputeCid)',
  'event DisputeResolved(uint256 indexed id, bool releasedToSeller)',
  'event Withdrawn(address indexed account, uint256 amount)',
  'error OrderNotFound()',
  'error NotBuyer()',
  'error NotSeller()',
  'error InvalidStatus(uint8 current)',
  'error InvalidAmount()',
  'error InvalidAddress()',
  'error InvalidWindow()',
  'error EmptyField()',
  'error TooEarly(uint256 availableAt)',
  'error TooLate(uint256 deadline)',
  'error NothingToWithdraw()',
  'error TransferFailed()',
  'error FeeTooHigh()',
  'error ArbiterIsParty()',
  'error OwnableUnauthorizedAccount(address account)'
];

const STATUS = ['Funded (dana ditahan)', 'Shipped (sudah dikirim)', 'Disputed (sengketa)', 'Completed (selesai)', 'Refunded (dikembalikan)'];
const STATUS_SHORT = ['Funded', 'Shipped', 'Disputed', 'Completed', 'Refunded'];

const ERR = {
  OrderNotFound: 'Pesanan dengan nomor itu tidak ada.',
  NotBuyer: 'Aksi ini hanya boleh dilakukan oleh PEMBELI pesanan ini.',
  NotSeller: 'Aksi ini hanya boleh dilakukan oleh PENJUAL pesanan ini.',
  InvalidStatus: 'Status pesanan tidak sesuai untuk aksi ini.',
  InvalidAmount: 'Jumlah dana harus lebih dari 0.',
  InvalidAddress: 'Alamat penjual tidak valid (kosong atau sama dengan alamat pembeli).',
  InvalidWindow: 'Batas waktu harus antara 1 menit dan 30 hari.',
  EmptyField: 'Ada kolom wajib yang kosong.',
  TooEarly: 'Terlalu cepat: batas waktu belum terlewati.',
  TooLate: 'Terlambat: batas waktu sudah terlewati.',
  NothingToWithdraw: 'Tidak ada saldo yang bisa ditarik.',
  TransferFailed: 'Pengiriman ETH gagal.',
  FeeTooHigh: 'Biaya melebihi batas maksimum 5%.',
  ArbiterIsParty: 'Admin tidak boleh memutus sengketa pesanan miliknya sendiri.',
  OwnableUnauthorizedAccount: 'Aksi ini hanya boleh dilakukan oleh ADMIN (owner) kontrak.'
};

class UserError extends Error {}

let provider, signer, contract, account;
let isOwner = false;
let currentId = null;
const $ = (id) => document.getElementById(id);

// ===== Utilitas =====
function esc(s) {
  return String(s)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll(String.fromCharCode(34), '&quot;')
    .replaceAll(String.fromCharCode(39), '&#39;');
}
const short = (a) => a.slice(0, 6) + '...' + a.slice(-4);
const fmtTime = (ts) => (Number(ts) === 0 ? '-' : new Date(Number(ts) * 1000).toLocaleString('id-ID'));
const fmtEth = (wei) => ethers.formatEther(wei) + ' ETH';
const addrLink = (a) => `<a href='${EXPLORER}/address/${esc(a)}' target='_blank' rel='noopener'>${esc(a)}</a>`;
function rel(ts) {
  const d = Number(ts) - Math.floor(Date.now() / 1000);
  const m = Math.round(Math.abs(d) / 60);
  return d >= 0 ? 'sisa ' + m + ' menit' : 'lewat ' + m + ' menit';
}

function toast(msg, type) {
  const t = document.createElement('div');
  t.className = 'toast ' + (type || '');
  t.textContent = msg;
  $('toasts').appendChild(t);
  setTimeout(() => t.remove(), 5000);
}

function log(msg, type, txHash) {
  const d = document.createElement('div');
  if (type) d.className = type;
  const tm = document.createElement('time');
  tm.textContent = new Date().toLocaleTimeString('id-ID');
  d.appendChild(tm);
  d.appendChild(document.createTextNode(msg + ' '));
  if (txHash) {
    const a = document.createElement('a');
    a.href = EXPLORER + '/tx/' + txHash;
    a.target = '_blank';
    a.rel = 'noopener';
    a.textContent = 'lihat di Etherscan';
    d.appendChild(a);
  }
  $('log').prepend(d);
}

function setBusy(btn, on) {
  if (!btn) return;
  btn.disabled = on;
  btn.classList.toggle('busy', on);
}

function needContract() {
  if (!contract) {
    toast('Hubungkan wallet dulu (klik Connect Wallet).', 'warn');
    return false;
  }
  return true;
}

// ===== Penanganan error (termasuk penolakan kontrak) =====
function handleError(e) {
  console.error(e);
  if (e instanceof UserError) {
    log('Periksa isian: ' + e.message, 'warn');
    toast(e.message, 'warn');
    return;
  }
  if (e.code === 'ACTION_REJECTED' || e.code === 4001) {
    log('Transaksi dibatalkan oleh pengguna (User Denied).', 'warn');
    toast('Transaksi dibatalkan.', 'warn');
    return;
  }
  const name = e.revert && e.revert.name;
  if (name && ERR[name]) {
    log('Ditolak kontrak (' + name + '): ' + ERR[name], 'err');
    toast(ERR[name], 'err');
    return;
  }
  if (e.code === 'CALL_EXCEPTION') {
    const m = 'Ditolak kontrak: syarat tidak terpenuhi (cek peran akun, status pesanan, atau batas waktu).';
    log(m, 'err');
    toast(m, 'err');
    return;
  }
  if (e.code === 'INSUFFICIENT_FUNDS') {
    const m = 'Saldo ETH tidak cukup untuk dana dan ongkos gas.';
    log(m, 'err');
    toast(m, 'err');
    return;
  }
  const m = e.shortMessage || e.message || 'Terjadi kesalahan.';
  log('Error: ' + m, 'err');
  toast(m, 'err');
}

// ===== IPFS (Pinata) =====
async function uploadToIPFS(file) {
  if (!CFG.PINATA_JWT || CFG.PINATA_JWT.startsWith('ISI_')) throw new UserError('PINATA_JWT belum diisi di config.js.');
  const form = new FormData();
  form.append('file', file);
  form.append('pinataMetadata', JSON.stringify({ name: 'rekberchain-' + file.name }));
  log('Mengunggah ' + file.name + ' ke IPFS (Pinata)...');
  const res = await fetch('https://api.pinata.cloud/pinning/pinFileToIPFS', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + CFG.PINATA_JWT },
    body: form
  });
  if (!res.ok) {
    const hint = res.status === 401 ? ' (JWT salah)' : res.status === 403 ? ' (izin key kurang)' : '';
    throw new Error('Upload Pinata gagal: HTTP ' + res.status + hint);
  }
  const data = await res.json();
  log('Upload IPFS berhasil. CID: ' + data.IpfsHash, 'good');
  return data.IpfsHash;
}

// Kalau tidak ada berkas, isian teks dibuat menjadi berkas JSON lalu diunggah.
async function toCid(input, obj) {
  const f = input.files[0];
  if (f) return uploadToIPFS(f);
  const json = new File([JSON.stringify(obj, null, 2)], 'data.json', { type: 'application/json' });
  return uploadToIPFS(json);
}

async function previewCid(cid) {
  const box = $('preview');
  box.classList.remove('hide');
  box.textContent = 'Mengambil isi dari IPFS...';
  const url = CFG.IPFS_GATEWAY + cid;
  log('Mengambil isi IPFS: ' + cid);
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 20000);
    const res = await fetch(url, { signal: ctrl.signal });
    clearTimeout(timer);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const blob = await res.blob();
    const type = blob.type || res.headers.get('content-type') || '';
    if (type.startsWith('image/')) {
      box.textContent = '';
      const img = document.createElement('img');
      img.src = URL.createObjectURL(blob);
      img.alt = 'Berkas IPFS';
      box.appendChild(img);
    } else {
      const txt = await blob.text();
      box.textContent = txt.includes(String.fromCharCode(0)) ? 'Berkas bertipe ' + type + ' (bukan teks). Klik Buka untuk melihatnya.' : txt.slice(0, 2000);
    }
    log('Isi berkas IPFS berhasil diambil (retrieve).', 'good');
  } catch (e) {
    const m = e.name === 'AbortError' ? 'waktu habis (gateway lambat)' : e.message;
    box.textContent = 'Gagal mengambil isi: ' + m;
    log('Gagal mengambil IPFS: ' + m, 'err');
  }
}

// ===== Koneksi wallet =====
async function connectWallet() {
  const btn = $('btnConnect');
  try {
    if (!window.ethereum) throw new UserError('MetaMask belum terpasang di Chrome ini.');
    if (!CFG.CONTRACT_ADDRESS || CFG.CONTRACT_ADDRESS.startsWith('0xISI')) throw new UserError('Alamat kontrak belum diisi di config.js.');
    setBusy(btn, true);
    provider = new ethers.BrowserProvider(window.ethereum);
    await provider.send('eth_requestAccounts', []);
    let net = await provider.getNetwork();
    if (Number(net.chainId) !== CFG.CHAIN_ID) {
      try {
        await provider.send('wallet_switchEthereumChain', [{ chainId: '0x' + CFG.CHAIN_ID.toString(16) }]);
        provider = new ethers.BrowserProvider(window.ethereum);
        net = await provider.getNetwork();
      } catch (_) {
        $('netPill').textContent = 'Jaringan salah';
        $('netPill').className = 'pill bad';
        throw new UserError('Jaringan salah. Ganti MetaMask ke Sepolia lalu klik Connect lagi.');
      }
    }
    signer = await provider.getSigner();
    account = await signer.getAddress();
    contract = new ethers.Contract(CFG.CONTRACT_ADDRESS, ABI, signer);
    isOwner = (await contract.owner()).toLowerCase() === account.toLowerCase();

    document.body.classList.add('connected');
    $('netPill').textContent = 'Sepolia';
    $('netPill').className = 'pill on';
    btn.textContent = short(account);
    $('stFee').textContent = Number(await contract.feeBps()) / 100 + ' %';
    $('stContract').innerHTML = `<a href='${EXPLORER}/address/${esc(CFG.CONTRACT_ADDRESS)}' target='_blank' rel='noopener'>${short(CFG.CONTRACT_ADDRESS)}</a>`;
    await refreshHeader();
    await checkPending();
    await refreshMine();
    log('Wallet terhubung: ' + short(account), 'good');
    toast('Wallet terhubung.', 'good');
    window.ethereum.on('accountsChanged', () => location.reload());
    window.ethereum.on('chainChanged', () => location.reload());
  } catch (e) {
    handleError(e);
  } finally {
    setBusy(btn, false);
  }
}

async function refreshHeader() {
  $('stAccount').innerHTML = `<span class='mono'>${short(account)}</span><button class='btn sm' data-copy='${esc(account)}'>Salin</button>`;
  const bal = await provider.getBalance(account);
  $('stBalance').textContent = Number(ethers.formatEther(bal)).toFixed(5) + ' ETH';
  $('stRole').textContent = isOwner ? 'Admin (owner kontrak)' : 'Pengguna (pembeli atau penjual)';
}

// ===== Mengirim transaksi (generik) =====
function parseEvents(rc) {
  const out = [];
  for (const l of rc.logs) {
    if (l.address.toLowerCase() !== CFG.CONTRACT_ADDRESS.toLowerCase()) continue;
    try {
      const p = contract.interface.parseLog(l);
      if (p) out.push(p);
    } catch (_) {}
  }
  return out;
}
function fmtArg(v) {
  if (typeof v === 'bigint') return v.toString();
  const s = String(v);
  return s.startsWith('0x') && s.length === 42 ? short(s) : s;
}
function logEvents(rc) {
  const evs = parseEvents(rc);
  evs.forEach((p) => {
    const args = p.fragment.inputs.map((x, i) => x.name + '=' + fmtArg(p.args[i])).join(', ');
    log('Event ' + p.name + ' (' + args + ')', 'good');
  });
  return evs;
}

async function sendTx(label, fn, btn) {
  if (!needContract()) return null;
  setBusy(btn, true);
  try {
    log(label + ': menunggu konfirmasi di MetaMask...');
    const tx = await fn();
    log(label + ': transaksi terkirim. TxHash: ' + tx.hash, '', tx.hash);
    toast('Transaksi terkirim, menunggu blok...');
    const rc = await tx.wait();
    const evs = logEvents(rc);
    log(label + ': sukses di blok #' + rc.blockNumber, 'good');
    toast(label + ' berhasil.', 'good');
    await refreshHeader();
    await checkPending();
    await refreshMine();
    if (currentId !== null) await loadOrder(currentId);
    return { rc, evs };
  } catch (e) {
    handleError(e);
    return null;
  } finally {
    setBusy(btn, false);
  }
}

// ===== Buat pesanan =====
async function createOrder() {
  if (!needContract()) return;
  const btn = $('btnCreate');
  try {
    const seller = $('inSeller').value.trim();
    const title = $('inTitle').value.trim();
    if (!ethers.isAddress(seller)) throw new UserError('Alamat penjual belum valid (42 karakter berawalan 0x).');
    if (seller.toLowerCase() === account.toLowerCase()) throw new UserError('Alamat penjual tidak boleh sama dengan akunmu.');
    if (!title) throw new UserError('Judul barang wajib diisi.');
    let value;
    try {
      value = ethers.parseEther($('inAmount').value.trim());
    } catch (_) {
      throw new UserError('Jumlah dana tidak valid. Contoh: 0.001');
    }
    if (value <= 0n) throw new UserError('Jumlah dana harus lebih dari 0.');
    const shipM = Number($('inShipMin').value);
    const confM = Number($('inConfMin').value);
    if (!(shipM >= 1) || !(confM >= 1)) throw new UserError('Batas waktu minimal 1 menit.');

    setBusy(btn, true);
    const cid = await toCid($('inSpecFile'), { title: title, deskripsi: $('inDesc').value.trim(), dibuat: new Date().toISOString() });
    const res = await sendTx('Buat pesanan', () =>
      contract.createOrder(seller, title, cid, BigInt(Math.floor(shipM * 60)), BigInt(Math.floor(confM * 60)), { value: value })
    );
    if (res) {
      const ev = res.evs.find((p) => p.name === 'OrderCreated');
      if (ev) {
        $('inOrderId').value = ev.args[0].toString();
        await loadOrder(ev.args[0]);
      }
    }
  } catch (e) {
    handleError(e);
  } finally {
    setBusy(btn, false);
  }
}

// ===== Muat dan tampilkan pesanan =====
async function loadOrder(id) {
  if (!needContract()) return;
  try {
    const o = await contract.getOrder(id);
    currentId = BigInt(id);
    renderOrder(o);
  } catch (e) {
    currentId = null;
    $('orderBox').classList.add('hide');
    handleError(e);
  }
}

function cidCell(cid) {
  if (!cid) return '-';
  return `<span class='mono'>${esc(cid)}</span><button class='btn sm' data-view='${esc(cid)}'>Lihat isi</button><a class='btn sm' href='${esc(CFG.IPFS_GATEWAY)}${esc(cid)}' target='_blank' rel='noopener'>Buka</a>`;
}

function hintFor(st, isBuyer, isSeller) {
  const who = isBuyer ? 'Pembeli' : isSeller ? 'Penjual' : isOwner ? 'Admin' : 'Pengamat';
  const t = [
    isSeller ? 'Kirim barangnya, lalu klik Tandai dikirim dan lampirkan bukti.' : isBuyer ? 'Menunggu penjual mengirim. Kalau lewat batas kirim, kamu bisa Refund.' : 'Menunggu penjual mengirim barang.',
    isBuyer ? 'Barang sudah dikirim. Konfirmasi kalau sudah diterima, atau ajukan sengketa kalau bermasalah.' : isSeller ? 'Menunggu pembeli konfirmasi. Kalau pembeli diam sampai batas konfirmasi, kamu bisa Klaim dana.' : 'Menunggu pembeli konfirmasi.',
    isOwner ? 'Ada sengketa. Putuskan dana ke penjual atau ke pembeli.' : 'Sengketa menunggu keputusan Admin.',
    'Selesai. Dana masuk ke saldo tarik penjual (dan biaya platform ke admin). Gunakan Tarik dana.',
    'Dana dikembalikan ke saldo tarik pembeli. Gunakan Tarik dana.'
  ];
  return 'Peran kamu di pesanan ini: ' + who + '. ' + t[st];
}

function renderOrder(o) {
  const st = Number(o.status);
  const me = account.toLowerCase();
  const isBuyer = o.buyer.toLowerCase() === me;
  const isSeller = o.seller.toLowerCase() === me;
  const meTag = (a) => (a.toLowerCase() === me ? ` <span class='badge s1'>Anda</span>` : '');

  const third = st === 4 ? 'Dikembalikan' : st === 2 ? 'Sengketa' : 'Selesai';
  const idx = st === 0 ? 0 : st === 1 ? 1 : 2;
  $('steps').innerHTML = ['Dana ditahan', 'Dikirim', third].map((label, i) => {
    const cls = ['step'];
    if (i < idx || st === 3) cls.push('done');
    if (i === idx) cls.push('active');
    if (i === 2 && st === 2) cls.push('warn');
    if (i === 2 && st === 4) cls.push('bad');
    return `<div class='${cls.join(' ')}'><span>${i + 1}</span>${label}</div>`;
  }).join('');

  const confirmBy = Number(o.shippedAt) + Number(o.confirmWindow);
  $('orderTable').innerHTML = `
    <tr><td>Nomor</td><td>#${o.id}</td></tr>
    <tr><td>Judul</td><td>${esc(o.title)}</td></tr>
    <tr><td>Status</td><td><span class='badge s${st}'>${STATUS[st]}</span></td></tr>
    <tr><td>Pembeli</td><td class='mono'>${addrLink(o.buyer)}${meTag(o.buyer)}</td></tr>
    <tr><td>Penjual</td><td class='mono'>${addrLink(o.seller)}${meTag(o.seller)}</td></tr>
    <tr><td>Dana ditahan</td><td>${fmtEth(o.amount)} (biaya platform ${Number(o.feeBps) / 100}%)</td></tr>
    <tr><td>Dibuat</td><td>${fmtTime(o.createdAt)}</td></tr>
    <tr><td>Batas kirim</td><td>${fmtTime(o.shipDeadline)}${st === 0 ? ' (' + rel(o.shipDeadline) + ')' : ''}</td></tr>
    <tr><td>Dikirim pada</td><td>${fmtTime(o.shippedAt)}</td></tr>
    <tr><td>Batas konfirmasi</td><td>${st === 1 ? fmtTime(confirmBy) + ' (' + rel(confirmBy) + ')' : Number(o.confirmWindow) / 60 + ' menit'}</td></tr>
    <tr><td>Spesifikasi (IPFS)</td><td>${cidCell(o.specCid)}</td></tr>
    <tr><td>Bukti kirim (IPFS)</td><td>${cidCell(o.proofCid)}</td></tr>
    <tr><td>Alasan sengketa (IPFS)</td><td>${cidCell(o.disputeCid)}</td></tr>`;

  $('preview').classList.add('hide');
  $('hint').textContent = hintFor(st, isBuyer, isSeller);

  // Tombol aksi hanya sesuai peran dan status. Mode penguji menampilkan semuanya.
  const all = $('chkAll').checked;
  const box = $('actions');
  box.innerHTML = '';
  const id = o.id;
  const add = (text, cls, fn) => {
    const b = document.createElement('button');
    b.className = 'btn ' + cls;
    b.textContent = text;
    b.onclick = () => fn(b);
    box.appendChild(b);
  };

  if ((st === 0 && isSeller) || all) {
    add('Tandai dikirim (kirim bukti)', '', async (b) => {
      try {
        setBusy(b, true);
        const cid = await toCid($('inEvidence'), { catatan: $('inNote').value.trim() || 'Barang dikirim', waktu: new Date().toISOString() });
        await sendTx('Tandai dikirim', () => contract.markShipped(id, cid));
      } catch (e) {
        handleError(e);
      } finally {
        setBusy(b, false);
      }
    });
  }
  if ((st === 0 && isBuyer) || all) add('Refund (penjual tidak kirim)', 'bad', (b) => sendTx('Refund', () => contract.refundIfNotShipped(id), b));
  if ((st === 1 && isBuyer) || all) add('Konfirmasi barang diterima', 'ok', (b) => sendTx('Konfirmasi terima', () => contract.confirmReceived(id), b));
  if ((st === 1 && isBuyer) || all) {
    add('Ajukan sengketa', 'bad', async (b) => {
      try {
        const note = $('inNote').value.trim();
        if (!note && !$('inEvidence').files[0]) throw new UserError('Isi catatan alasan atau pilih berkas bukti dulu.');
        setBusy(b, true);
        const cid = await toCid($('inEvidence'), { alasan: note, waktu: new Date().toISOString() });
        await sendTx('Ajukan sengketa', () => contract.openDispute(id, cid));
      } catch (e) {
        handleError(e);
      } finally {
        setBusy(b, false);
      }
    });
  }
  if ((st === 1 && isSeller) || all) add('Klaim dana (pembeli diam)', 'ok', (b) => sendTx('Klaim dana', () => contract.claimAfterTimeout(id), b));
  if ((st === 2 && isOwner) || all) {
    add('Putuskan: dana ke penjual', 'ok', (b) => sendTx('Putusan ke penjual', () => contract.resolveDispute(id, true), b));
    add('Putuskan: dana ke pembeli', 'bad', (b) => sendTx('Putusan ke pembeli', () => contract.resolveDispute(id, false), b));
  }
  $('orderBox').classList.remove('hide');
}

// ===== Pesanan saya (membaca array di kontrak) =====
async function refreshMine() {
  if (!contract) return;
  try {
    const [b, s] = await Promise.all([contract.getBuyerOrders(account), contract.getSellerOrders(account)]);
    const items = [];
    b.forEach((id) => items.push({ id: id, role: 'Pembeli' }));
    s.forEach((id) => items.push({ id: id, role: 'Penjual' }));
    const box = $('mine');
    if (!items.length) {
      box.innerHTML = `<div class='empty'>Belum ada pesanan untuk akun ini.</div>`;
      return;
    }
    const last = items.slice(-12);
    const orders = await Promise.all(last.map((it) => contract.getOrder(it.id)));
    box.innerHTML = '';
    last.forEach((it, i) => {
      const c = document.createElement('button');
      c.className = 'chip';
      c.textContent = '#' + it.id + ' ' + it.role + ' - ' + STATUS_SHORT[Number(orders[i].status)];
      c.onclick = () => {
        $('inOrderId').value = it.id.toString();
        loadOrder(it.id);
      };
      box.appendChild(c);
    });
  } catch (e) {
    handleError(e);
  }
}

// ===== Saldo dan penarikan (pull payment) =====
async function checkPending() {
  if (!contract) return;
  try {
    const v = await contract.pendingWithdrawals(account);
    $('stPending').textContent = ethers.formatEther(v) + ' ETH';
    $('btnWithdraw').disabled = v === 0n;
  } catch (e) {
    handleError(e);
  }
}
async function withdraw() {
  await sendTx('Tarik dana', () => contract.withdraw(), $('btnWithdraw'));
  await checkPending();
}

// ===== Pasang tombol =====
$('btnConnect').onclick = connectWallet;
$('btnCreate').onclick = createOrder;
$('btnLoad').onclick = () => {
  const v = $('inOrderId').value.trim();
  if (!/^[0-9]+$/.test(v)) {
    toast('Nomor pesanan harus berupa angka.', 'warn');
    return;
  }
  loadOrder(BigInt(v));
};
$('btnPending').onclick = checkPending;
$('btnWithdraw').onclick = withdraw;
$('btnMine').onclick = refreshMine;
$('chkAll').onchange = () => {
  if (currentId !== null) loadOrder(currentId);
};
document.addEventListener('click', (ev) => {
  const c = ev.target.closest('[data-copy]');
  if (c) {
    navigator.clipboard.writeText(c.dataset.copy);
    toast('Alamat disalin.', 'good');
    return;
  }
  const v = ev.target.closest('[data-view]');
  if (v) previewCid(v.dataset.view);
});
log('Siap. Klik Connect Wallet untuk memulai.');
