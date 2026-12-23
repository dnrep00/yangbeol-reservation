// 안내문 그림을 찍을 때 쓰는 가짜 신청서. 개인정보가 나오지 않게 예시 값만 넣는다.
export const FORM = (q) => `<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<style>body{font-family:'Malgun Gothic',sans-serif;margin:150px 12px 40px;color:#333}h1{font-size:20px}label{display:block;font-weight:600;margin:12px 0 4px;font-size:14px}
input[type=text]{width:100%;box-sizing:border-box;padding:10px;border:1px solid #bbb;font-size:15px}.c{display:flex;gap:8px;align-items:center;margin-top:12px;font-size:14px}.captcha img{display:block;margin:14px 0 8px}
.go{display:block;margin:18px auto;padding:12px 24px;background:#114791;color:#fff;border:0;font-size:15px}</style>
<h1>시설예약신청</h1><form id="writeForm" method="post" action="?action=write_proc">
<input type="hidden" name="start_date" value="${q.get('base_date')}"><input type="hidden" name="place_code" value="${q.get('place_cd') || q.get('place')}"><input type="hidden" name="time_datas" value="${q.get('time_no')}"><input type="hidden" name="mem_no" value="0">
<label>신청자명</label><input type="text" id="mem_nm" name="mem_nm" value="홍길동">
<label>대표자(또는 단체명)</label><input type="text" id="team_nm" name="team_nm">
<div class="c"><input type="radio" name="team_yn" id="team_yn1" value="Y">단체 <input type="radio" name="team_yn" id="team_yn2" value="N">개인</div>
<label>참가인원(명)</label><input type="text" id="users" name="users">
<label>휴대전화번호</label><input type="text" id="mobile_tel" name="mobile_tel" value="010-0000-0000">
<label>이용목적</label><input type="text" id="purpose" name="purpose">
<div class="c"><input type="checkbox" name="agree_use" value="Y">시설사용 조건 및 운영조례 동의</div>
<div class="c"><input type="checkbox" name="agree_private" value="Y">개인정보 수집·이용 동의</div>
<div class="captcha"><img src="/Captcha/String" width="150" height="50" alt=""><input type="text" name="captcha" placeholder="자동입력 방지 문자를 입력하세요."></div>
<button type="submit" class="go">시설예약신청</button></form></html>`;
