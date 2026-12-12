// =====================================================================
// 전시 다이어리 · config.js
// 여기 들어가는 두 값은 브라우저에 공개돼도 되는 값이다.
// (데이터는 RLS가 지킨다. secret key·Gemini 키는 절대 여기에 넣지 않는다.)
// Supabase 대시보드 → Project Settings → API 에서 복사한다.
// =====================================================================

export const SUPABASE_URL = 'https://vspaxpukhmttmchzblmp.supabase.co';
export const SUPABASE_KEY = 'sb_publishable_jh2UzB5mtnEo8DvYBjlPsw_SoMIuyQ0'; // publishable key (anon key도 동작)

// 화면 설정
export const BUCKET = 'art-photos';
export const MAX_RECORD_SEC = 90;       // 음성 답변 최대 길이(초). 받아쓰기 요청 크기 때문에 90초 이하로 둔다.
export const PHOTO_MAX_EDGE = 1280;     // 업로드 사진 긴 변(px)
export const PHOTO_QUALITY = 0.85;      // JPEG 품질
export const UPLOAD_CONCURRENCY = 2;    // 한 번에 등록할 때 동시에 처리할 작품 수
