-- 記録中の活動を予定へ紐づけておく（issue #1839）
ALTER TABLE `RunningActivity` ADD COLUMN `plannedCalendarId` VARCHAR(191) NULL,
    ADD COLUMN `plannedEventId` VARCHAR(191) NULL,
    ADD COLUMN `plannedTitle` VARCHAR(191) NULL;
