-- Behavior profiles relearn when the app's own version (`app_version`) changes.
-- Until now the recorded version was the SDK version, so forget it: the first
-- report carrying an app version records it without starting a relearn.
UPDATE "rasp_behavior_profile" SET "app_version" = '';
