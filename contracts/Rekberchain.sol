// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/access/Ownable.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @title RekberChain - Rekening Bersama (Escrow) terdesentralisasi
/// @notice Dana pembeli ditahan di kontrak sampai barang diterima atau sengketa diputuskan admin.
contract RekberChain is Ownable, ReentrancyGuard {
    // ===================== TIPE DATA =====================
    enum Status { Funded, Shipped, Disputed, Completed, Refunded }

    struct Order {
        uint256 id;
        address buyer;
        address seller;
        uint256 amount;       // dana yang ditahan (wei)
        uint16 feeBps;        // biaya platform saat order dibuat (basis points)
        Status status;
        uint64 createdAt;
        uint64 shipDeadline;  // batas waktu penjual mengirim (timestamp)
        uint64 shippedAt;
        uint64 confirmWindow; // lama waktu pembeli untuk konfirmasi (detik)
        string title;
        string specCid;       // CID IPFS: spesifikasi / invoice
        string proofCid;      // CID IPFS: bukti pengiriman
        string disputeCid;    // CID IPFS: alasan sengketa
    }

    // ===================== KONSTANTA =====================
    uint64 public constant MIN_WINDOW = 60;          // 1 menit (agar mudah didemokan)
    uint64 public constant MAX_WINDOW = 30 days;
    uint16 public constant MAX_FEE_BPS = 500;        // maksimal 5%

    // ===================== STATE =====================
    uint16 public feeBps;
    uint256 public orderCount;
    mapping(uint256 => Order) private orders;
    mapping(address => uint256) public pendingWithdrawals;
    mapping(address => uint256[]) private buyerOrders;
    mapping(address => uint256[]) private sellerOrders;

    // ===================== EVENT =====================
    event OrderCreated(uint256 indexed id, address indexed buyer, address indexed seller, uint256 amount, string specCid);
    event OrderShipped(uint256 indexed id, string proofCid);
    event OrderCompleted(uint256 indexed id, address indexed seller, uint256 payout, uint256 fee);
    event OrderRefunded(uint256 indexed id, address indexed buyer, uint256 amount);
    event DisputeOpened(uint256 indexed id, string disputeCid);
    event DisputeResolved(uint256 indexed id, bool releasedToSeller);
    event Withdrawn(address indexed account, uint256 amount);
    event FeeUpdated(uint16 newFeeBps);

    // ===================== ERROR KUSTOM =====================
    error OrderNotFound();
    error NotBuyer();
    error NotSeller();
    error InvalidStatus(Status current);
    error InvalidAmount();
    error InvalidAddress();
    error InvalidWindow();
    error EmptyField();
    error TooEarly(uint256 availableAt);
    error TooLate(uint256 deadline);
    error NothingToWithdraw();
    error TransferFailed();
    error FeeTooHigh();
    error ArbiterIsParty();

    // ===================== MODIFIER =====================
    modifier orderExists(uint256 id) {
        if (id == 0 || id > orderCount) revert OrderNotFound();
        _;
    }

    modifier onlyBuyer(uint256 id) {
        if (orders[id].buyer != msg.sender) revert NotBuyer();
        _;
    }

    modifier onlySeller(uint256 id) {
        if (orders[id].seller != msg.sender) revert NotSeller();
        _;
    }

    modifier inStatus(uint256 id, Status expected) {
        if (orders[id].status != expected) revert InvalidStatus(orders[id].status);
        _;
    }

    constructor(address initialOwner, uint16 initialFeeBps) Ownable(initialOwner) {
        if (initialFeeBps > MAX_FEE_BPS) revert FeeTooHigh();
        feeBps = initialFeeBps;
    }

    // ===================== FUNGSI PEMBELI =====================
    /// @notice Pembeli membuat pesanan dan menitipkan dana (msg.value) ke kontrak.
    function createOrder(
        address seller,
        string calldata title,
        string calldata specCid,
        uint64 shipWindow,
        uint64 confirmWindow
    ) external payable returns (uint256 id) {
        if (msg.value == 0) revert InvalidAmount();
        if (seller == address(0) || seller == msg.sender) revert InvalidAddress();
        if (bytes(title).length == 0 || bytes(specCid).length == 0) revert EmptyField();
        if (shipWindow < MIN_WINDOW || shipWindow > MAX_WINDOW) revert InvalidWindow();
        if (confirmWindow < MIN_WINDOW || confirmWindow > MAX_WINDOW) revert InvalidWindow();

        id = ++orderCount;
        Order storage o = orders[id];
        o.id = id;
        o.buyer = msg.sender;
        o.seller = seller;
        o.amount = msg.value;
        o.feeBps = feeBps;
        o.status = Status.Funded;
        o.createdAt = uint64(block.timestamp);
        o.shipDeadline = uint64(block.timestamp) + shipWindow;
        o.confirmWindow = confirmWindow;
        o.title = title;
        o.specCid = specCid;

        buyerOrders[msg.sender].push(id);
        sellerOrders[seller].push(id);

        emit OrderCreated(id, msg.sender, seller, msg.value, specCid);
    }

    /// @notice Pembeli mengonfirmasi barang diterima, dana diteruskan ke penjual.
    function confirmReceived(uint256 id)
        external
        orderExists(id)
        onlyBuyer(id)
        inStatus(id, Status.Shipped)
    {
        _release(id);
    }

    /// @notice Pembeli mengajukan sengketa selama masa konfirmasi.
    function openDispute(uint256 id, string calldata disputeCid)
        external
        orderExists(id)
        onlyBuyer(id)
        inStatus(id, Status.Shipped)
    {
        if (bytes(disputeCid).length == 0) revert EmptyField();
        Order storage o = orders[id];
        uint256 limit = uint256(o.shippedAt) + o.confirmWindow;
        if (block.timestamp > limit) revert TooLate(limit);

        o.status = Status.Disputed;
        o.disputeCid = disputeCid;
        emit DisputeOpened(id, disputeCid);
    }

    /// @notice Pembeli menarik kembali dana bila penjual tidak mengirim sampai batas waktu.
    function refundIfNotShipped(uint256 id)
        external
        orderExists(id)
        onlyBuyer(id)
        inStatus(id, Status.Funded)
    {
        Order storage o = orders[id];
        if (block.timestamp <= o.shipDeadline) revert TooEarly(uint256(o.shipDeadline) + 1);
        _refund(id);
    }

    // ===================== FUNGSI PENJUAL =====================
    /// @notice Penjual menandai barang sudah dikirim dan melampirkan bukti (CID IPFS).
    function markShipped(uint256 id, string calldata proofCid)
        external
        orderExists(id)
        onlySeller(id)
        inStatus(id, Status.Funded)
    {
        if (bytes(proofCid).length == 0) revert EmptyField();
        Order storage o = orders[id];
        if (block.timestamp > o.shipDeadline) revert TooLate(o.shipDeadline);

        o.status = Status.Shipped;
        o.shippedAt = uint64(block.timestamp);
        o.proofCid = proofCid;
        emit OrderShipped(id, proofCid);
    }

    /// @notice Penjual mengklaim dana bila pembeli diam sampai masa konfirmasi habis.
    function claimAfterTimeout(uint256 id)
        external
        orderExists(id)
        onlySeller(id)
        inStatus(id, Status.Shipped)
    {
        Order storage o = orders[id];
        uint256 availableAt = uint256(o.shippedAt) + o.confirmWindow;
        if (block.timestamp <= availableAt) revert TooEarly(availableAt + 1);
        _release(id);
    }

    // ===================== FUNGSI ADMIN (ARBITER) =====================
    /// @notice Admin memutuskan sengketa: dana ke penjual (true) atau kembali ke pembeli (false).
    function resolveDispute(uint256 id, bool releaseToSeller)
        external
        onlyOwner
        orderExists(id)
        inStatus(id, Status.Disputed)
    {
        Order storage o = orders[id];
        if (msg.sender == o.buyer || msg.sender == o.seller) revert ArbiterIsParty();

        emit DisputeResolved(id, releaseToSeller);
        if (releaseToSeller) {
            _release(id);
        } else {
            _refund(id);
        }
    }

    function setFeeBps(uint16 newFeeBps) external onlyOwner {
        if (newFeeBps > MAX_FEE_BPS) revert FeeTooHigh();
        feeBps = newFeeBps;
        emit FeeUpdated(newFeeBps);
    }

    // ===================== PENARIKAN DANA (PULL PAYMENT) =====================
    /// @notice Menarik saldo milik pemanggil. Pola Checks-Effects-Interactions + nonReentrant.
    function withdraw() external nonReentrant {
        // 1. CHECKS
        uint256 amount = pendingWithdrawals[msg.sender];
        if (amount == 0) revert NothingToWithdraw();

        // 2. EFFECTS (saldo dinolkan SEBELUM mengirim ETH)
        pendingWithdrawals[msg.sender] = 0;

        // 3. INTERACTIONS (panggilan eksternal paling akhir)
        (bool ok, ) = payable(msg.sender).call{value: amount}("");
        if (!ok) revert TransferFailed();

        emit Withdrawn(msg.sender, amount);
    }

    // ===================== FUNGSI BACA (VIEW) =====================
    function getOrder(uint256 id) external view orderExists(id) returns (Order memory) {
        return orders[id];
    }

    function getBuyerOrders(address account) external view returns (uint256[] memory) {
        return buyerOrders[account];
    }

    function getSellerOrders(address account) external view returns (uint256[] memory) {
        return sellerOrders[account];
    }

    // ===================== INTERNAL =====================
    function _release(uint256 id) private {
        Order storage o = orders[id];
        uint256 fee = (o.amount * o.feeBps) / 10_000;
        uint256 payout = o.amount - fee;

        o.status = Status.Completed;                 // effects
        pendingWithdrawals[o.seller] += payout;
        if (fee > 0) pendingWithdrawals[owner()] += fee;

        emit OrderCompleted(id, o.seller, payout, fee);
    }

    function _refund(uint256 id) private {
        Order storage o = orders[id];
        o.status = Status.Refunded;                  // effects
        pendingWithdrawals[o.buyer] += o.amount;
        emit OrderRefunded(id, o.buyer, o.amount);
    }
}
