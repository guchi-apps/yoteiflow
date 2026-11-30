-- 移動の詳細から始めた活動記録の紐づけ（issue #1810）
ALTER TABLE `RunningActivity` ADD COLUMN `travelId` VARCHAR(191) NULL;

ALTER TABLE `ActivityEventLink` ADD COLUMN `travelId` VARCHAR(191) NULL;

CREATE INDEX `ActivityEventLink_userId_travelId_idx` ON `ActivityEventLink`(`userId`, `travelId`);
