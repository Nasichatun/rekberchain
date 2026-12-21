# RekberChain 
Rekening bersama (escrow) terdesentralisasi di Ethereum Sepolia. Uang pembeli 
ditahan oleh smart contract dan baru diteruskan ke penjual setelah barang 
diterima atau sengketa diputuskan admin. 
## Fitur - Pesanan dengan dana ditahan di kontrak - Berkas spesifikasi, bukti kirim, dan alasan sengketa disimpan di IPFS 
(Pinata), CID disimpan di kontrak - Penarikan dana dengan pola pull payment, Checks-Effects-Interactions, dan 
ReentrancyGuard - Akses admin (Ownable) untuk memutus sengketa - Refund otomatis bila penjual tidak kirim, dan klaim dana bila pembeli diam 
## Teknologi 
Solidity ^0.8.20, OpenZeppelin, Ethers.js v6, MetaMask, IPFS/Pinata, Sepolia 
Testnet 
## Kontrak - Alamat: 0x1E4ab667E187D9f9520EEC48490E141e2E43Dfe5 - Etherscan (terverifikasi): 
https://sepolia.etherscan.io/address/0x1E4ab667E187D9f9520EEC48490E141e2E43Dfe5#code 
## Cara menjalankan 
1. Salin frontend/config.example.js menjadi frontend/config.js 
2. Isi CONTRACT_ADDRESS dan PINATA_JWT 
3. Buka frontend/index.html dengan Live Server di Chrome, lalu hubungkan 
MetaMask (Sepolia) 
## Pengujian - Remix VM: 11 skenario (sukses dan ditolak) - Sepolia: alur normal, sengketa, penolakan kontrak, dan refund
## Catatan keamanan 
config.js berisi kunci rahasia dan sengaja tidak diunggah. 
## Penulis 
Nasichatun, 6724600018 - Prodi Sistem Informasi, UPS Tegal
