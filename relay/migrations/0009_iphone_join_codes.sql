-- Pairing codes can also add your iPhone: the Mac's Setup shows one as a QR code (POST /v1/pair { for: "iphone" }).
ALTER TABLE computer_pairs ADD COLUMN kind TEXT NOT NULL DEFAULT 'computer';
