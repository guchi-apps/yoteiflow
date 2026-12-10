-- リフレッシュトークンの失効予定時刻（期限付きのトークンのときだけ入る。issue #1947）
ALTER TABLE `GoogleAccount` ADD COLUMN `refreshTokenExpiresAt` DATETIME(3) NULL;
