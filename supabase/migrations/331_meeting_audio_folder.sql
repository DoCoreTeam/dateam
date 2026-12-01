-- 331: 회의노트에 녹음 폴더 id 칸 (P0187 I01)
--
-- 녹음이 드라이브의 월 폴더 하나에 회의 id 이름으로 섞여 쌓였다. 사람이 회의를 못 찾고,
-- 월은 올린 시각으로 정해 월말 회의가 두 폴더로 갈렸다.
-- 회의마다 폴더를 하나 만들고 그 id 를 여기에 박는다. 둘째 구간부터는 이 값을 다시 쓴다.
-- 동시에 두 구간이 처음 폴더를 만들면 이 칸이 비어 있을 때만 쓰는 조건부 갱신으로 하나만 남긴다.
--
-- 보안 (LOOP.md 7절 세 질문)
--   ① 새 데이터를 저장하나 — 드라이브 폴더 id 한 칸. 새 표 없음, meeting_notes 의 RLS 그대로
--   ② 새 창구를 여나 — 아니다. 기존 녹음 업로드 창구(로그인과 본인 회의 확인 뒤 서비스롤)만 쓴다
--   ③ 밖에서 온 값을 다루나 — 드라이브 응답의 폴더 id 만 담는다
--
-- 되돌리기: ALTER TABLE meeting_notes DROP COLUMN IF EXISTS audio_folder_drive_id;

ALTER TABLE meeting_notes ADD COLUMN IF NOT EXISTS audio_folder_drive_id text;
