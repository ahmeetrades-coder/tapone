-- #62 indexed face duplicate lookup + #66 retention archive log
CREATE TABLE IF NOT EXISTS face_photo_hashes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  verification_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  direction TEXT NOT NULL DEFAULT 'photo',
  image_url TEXT NOT NULL DEFAULT '',
  image_hash TEXT,
  perceptual_hash TEXT,
  b0 TEXT NOT NULL DEFAULT '',
  b1 TEXT NOT NULL DEFAULT '',
  b2 TEXT NOT NULL DEFAULT '',
  b3 TEXT NOT NULL DEFAULT '',
  b4 TEXT NOT NULL DEFAULT '',
  b5 TEXT NOT NULL DEFAULT '',
  b6 TEXT NOT NULL DEFAULT '',
  b7 TEXT NOT NULL DEFAULT '',
  b8 TEXT NOT NULL DEFAULT '',
  b9 TEXT NOT NULL DEFAULT '',
  b10 TEXT NOT NULL DEFAULT '',
  b11 TEXT NOT NULL DEFAULT '',
  b12 TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS face_photo_hashes_image_hash_idx ON face_photo_hashes(image_hash);
CREATE INDEX IF NOT EXISTS face_photo_hashes_user_idx ON face_photo_hashes(user_id);
CREATE INDEX IF NOT EXISTS face_photo_hashes_verification_idx ON face_photo_hashes(verification_id);
CREATE INDEX IF NOT EXISTS face_photo_hashes_b0_idx ON face_photo_hashes(b0);
CREATE INDEX IF NOT EXISTS face_photo_hashes_b1_idx ON face_photo_hashes(b1);
CREATE INDEX IF NOT EXISTS face_photo_hashes_b2_idx ON face_photo_hashes(b2);
CREATE INDEX IF NOT EXISTS face_photo_hashes_b3_idx ON face_photo_hashes(b3);
CREATE INDEX IF NOT EXISTS face_photo_hashes_b4_idx ON face_photo_hashes(b4);
CREATE INDEX IF NOT EXISTS face_photo_hashes_b5_idx ON face_photo_hashes(b5);
CREATE INDEX IF NOT EXISTS face_photo_hashes_b6_idx ON face_photo_hashes(b6);
CREATE INDEX IF NOT EXISTS face_photo_hashes_b7_idx ON face_photo_hashes(b7);
CREATE INDEX IF NOT EXISTS face_photo_hashes_b8_idx ON face_photo_hashes(b8);
CREATE INDEX IF NOT EXISTS face_photo_hashes_b9_idx ON face_photo_hashes(b9);
CREATE INDEX IF NOT EXISTS face_photo_hashes_b10_idx ON face_photo_hashes(b10);
CREATE INDEX IF NOT EXISTS face_photo_hashes_b11_idx ON face_photo_hashes(b11);
CREATE INDEX IF NOT EXISTS face_photo_hashes_b12_idx ON face_photo_hashes(b12);
INSERT INTO face_photo_hashes (verification_id,user_id,direction,image_url,image_hash,perceptual_hash,b0,b1,b2,b3,b4,b5,b6,b7,b8,b9,b10,b11,b12,created_at)
SELECT fv.id,fv.user_id,COALESCE(json_extract(j.value,'$.direction'),'photo'),COALESCE(json_extract(j.value,'$.imageUrl'),fv.image_url),json_extract(j.value,'$.imageHash'),json_extract(j.value,'$.perceptualHash'),COALESCE(substr(json_extract(j.value,'$.perceptualHash'),1,2),''), COALESCE(substr(json_extract(j.value,'$.perceptualHash'),3,2),''), COALESCE(substr(json_extract(j.value,'$.perceptualHash'),5,2),''), COALESCE(substr(json_extract(j.value,'$.perceptualHash'),7,1),''), COALESCE(substr(json_extract(j.value,'$.perceptualHash'),8,1),''), COALESCE(substr(json_extract(j.value,'$.perceptualHash'),9,1),''), COALESCE(substr(json_extract(j.value,'$.perceptualHash'),10,1),''), COALESCE(substr(json_extract(j.value,'$.perceptualHash'),11,1),''), COALESCE(substr(json_extract(j.value,'$.perceptualHash'),12,1),''), COALESCE(substr(json_extract(j.value,'$.perceptualHash'),13,1),''), COALESCE(substr(json_extract(j.value,'$.perceptualHash'),14,1),''), COALESCE(substr(json_extract(j.value,'$.perceptualHash'),15,1),''), COALESCE(substr(json_extract(j.value,'$.perceptualHash'),16,1),''),fv.created_at
FROM face_verifications fv, json_each(fv.photos_json) j
WHERE fv.photos_json IS NOT NULL AND json_valid(fv.photos_json);
INSERT INTO face_photo_hashes (verification_id,user_id,direction,image_url,image_hash,perceptual_hash,b0,b1,b2,b3,b4,b5,b6,b7,b8,b9,b10,b11,b12,created_at)
SELECT fv.id,fv.user_id,'photo',fv.image_url,fv.image_hash,NULL,COALESCE(substr(NULL,1,2),''), COALESCE(substr(NULL,3,2),''), COALESCE(substr(NULL,5,2),''), COALESCE(substr(NULL,7,1),''), COALESCE(substr(NULL,8,1),''), COALESCE(substr(NULL,9,1),''), COALESCE(substr(NULL,10,1),''), COALESCE(substr(NULL,11,1),''), COALESCE(substr(NULL,12,1),''), COALESCE(substr(NULL,13,1),''), COALESCE(substr(NULL,14,1),''), COALESCE(substr(NULL,15,1),''), COALESCE(substr(NULL,16,1),''),fv.created_at
FROM face_verifications fv
WHERE (fv.photos_json IS NULL OR NOT json_valid(fv.photos_json)) AND fv.image_hash IS NOT NULL;
CREATE TABLE IF NOT EXISTS retention_archive_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  rows_deleted INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS retention_archive_log_created_idx ON retention_archive_log(created_at);
