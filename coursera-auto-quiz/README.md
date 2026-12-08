# Coursera Quiz Study Assistant v1.6.0

Chrome extension Manifest V3 hỗ trợ quét câu hỏi Coursera, phân tích qua OpenAI hoặc API tương thích OpenAI, lưu ngân hàng câu hỏi theo từng môn học để tái sử dụng không tốn quota, và tự điền đáp án radio/checkbox. Có thể chuyển sang chế độ chỉ tô gợi ý. Tiện ích không tự nộp bài. Yêu cầu Chrome 110 trở lên.

## Cài đặt hoặc cập nhật

1. Mở `chrome://extensions` và bật **Developer mode**.
2. Chọn **Load unpacked** và chọn thư mục `coursera-auto-quiz` chứa `manifest.json`.
3. Nếu đã cài bản cũ, nhấn **Reload** ở thẻ extension.
4. **Tải lại tab Coursera** sau khi cập nhật để thay content script cũ.
5. Mở popup extension để cấu hình API.

Extension gọi API trực tiếp từ background. Không cần cài Node.js, chạy backend hoặc mở cổng 3030 để sử dụng extension.

## Cấu hình OpenAI

Điền ba trường trong popup:

| Trường | OpenAI chính thức | API tương thích OpenAI |
| --- | --- | --- |
| API URL | `https://api.openai.com/v1` | URL gốc do nhà cung cấp cấp, ví dụ `https://your-provider.example/v1` |
| Kiểu API | `Chat Completions` (mặc định) | Chọn `Responses` nếu nhà cung cấp đã tắt `/v1/chat/completions` |
| API key | API key của tài khoản OpenAI API | API key tương ứng với URL đã nhập |
| Model | `gpt-4o-mini`, hoặc model được tài khoản cấp quyền | Tên model chính xác của nhà cung cấp |

Có thể dán URL đầy đủ kết thúc bằng `/chat/completions` hoặc `/responses`. Với URL gốc chỉ có tên miền, client tự thêm `/v1/<endpoint>`. Khi đổi **Kiểu API**, client tự thay đuôi endpoint tương ứng. Không dùng địa chỉ trang chat hoặc trang quản lý key vào trường API URL.

**Chat Completions** và **Responses** là hai giao thức của OpenAI. Một số proxy (ví dụ xingchiapi) đã tắt `/v1/chat/completions` và trả lỗi 400 kèm yêu cầu dùng `/v1/responses`; khi đó chọn **Kiểu API = Responses** rồi Lưu cấu hình.

1. Nhấn **Lưu cấu hình**. Khi dùng tên miền API tùy chỉnh, Chrome sẽ xin quyền truy cập tên miền đó.
2. Nhấn **Kiểm tra kết nối** để kiểm tra API key và quyền dùng model. Nút này lưu cấu hình đang nhập rồi gửi một yêu cầu chat ngắn; nhà cung cấp có thể tính phí theo lượng sử dụng.
3. Khi kết nối thành công, mở trang quiz và nhấn **Quét lại trang**.

Key được lưu trong `chrome.storage.local` của extension và gửi bằng `Authorization: Bearer` tới API URL đã cấu hình. Để xóa key đã lưu, xóa nội dung ô API key rồi nhấn **Lưu cấu hình**. Key Gemini cũ không được dùng làm key OpenAI.

## Phân tích và điền đáp án

- Bật công tắc tiện ích ở góc trên popup.
- Bật **Tự động điền đáp án** để chọn radio và đồng bộ các checkbox theo kết quả AI; tắt tùy chọn để chỉ tô gợi ý.
- **Điền câu đầu** xử lý câu đầu tiên đã quét. **Phân tích & điền tất cả** xử lý tuần tự các câu hiện có trên trang.
- Thanh công cụ nổi trên trang cũng khởi chạy cùng tác vụ. Có thể đóng popup; tác vụ tiếp tục khi tab quiz vẫn mở. Mở lại popup để xem tiến độ hoặc nhấn **Dừng xử lý**.
- Tắt tiện ích hoặc dừng tác vụ sẽ chặn việc áp dụng kết quả đang chờ. Những đáp án đã điền trước đó được giữ lại.
- Nếu trang tải thêm câu sau khi cuộn, hãy quét lại và khởi chạy tác vụ mới. Mỗi tác vụ xử lý danh sách câu có tại thời điểm bắt đầu.
- Nếu nội dung hoặc thứ tự phương án thay đổi trong khi AI đang xử lý, kết quả cũ sẽ không được tự điền. Hãy quét và phân tích lại câu đó.

Tiện ích hỗ trợ câu chọn một và chọn nhiều; chưa xử lý câu tự luận, kéo thả, hình ảnh hoặc công thức không có văn bản trong DOM. Bạn kiểm tra lại đáp án trước khi tự nộp bài.

## Ngân hàng câu hỏi (nhiều môn, tiết kiệm quota)

- **Cách hoạt động**: Khi phân tích câu hỏi lần đầu qua API, đáp án được tự động lưu vào `chrome.storage.local` (kèm quyền `unlimitedStorage`) và phân nhóm theo từng môn học trên Coursera (`/learn/<ten-mon>`). Các lần làm bài sau gặp lại câu hỏi đó, tiện ích sẽ lấy thẳng đáp án từ ngân hàng mà không gọi API và không tốn quota.
- **Hỗ trợ đảo thứ tự đáp án**: Khóa nhận diện được tính theo nội dung câu hỏi, loại câu hỏi và tập nội dung phương án đã sắp xếp chuẩn hóa, nên dù Coursera đảo vị trí A/B/C/D giữa các lần làm bài, tiện ích vẫn khớp đúng và ánh xạ lại đúng nhãn phương án hiện tại.
- **Tự xác nhận đúng/sai sau khi nộp bài**: Sau khi nộp bài, hãy mở trang xem kết quả/chấm điểm (feedback) của Coursera để tiện ích đọc trạng thái từng câu. Câu đúng được đánh dấu **Đã xác nhận**; câu sai sẽ bị gỡ đáp án sai và ghi nhận tổ hợp đã sai để lần hỏi AI tiếp theo tránh lặp lại (với câu chọn một, nếu đã loại trừ `N - 1` phương án sai, tiện ích tự suy luận phương án còn lại).
- **Chế độ chỉ dùng ngân hàng**: Bật **Chỉ dùng ngân hàng, không gọi AI** trong popup để làm bài hoàn toàn từ dữ liệu đã lưu mà không cần API key hay quota. Chế độ **Dùng ngân hàng trước khi gọi AI** được bật mặc định.
- **Xuất / Nhập file JSON**: Nhấn **Quản lý / Xuất / Nhập** trong popup để mở trang quản lý toàn màn hình: xem thống kê theo môn, tìm kiếm, lọc theo trạng thái, xóa từng câu hoặc xuất/nhập file JSON chia sẻ cho máy khác hoặc bạn bè. File xuất ra không bao gồm API key hay thông tin xác thực.
- **Giới hạn**: Cơ chế tự xác nhận đúng/sai dựa vào nhãn phản hồi trong DOM của Coursera (như `Correct`, `Incorrect`, `1 / 1 point`, `0 / 1 point`, ...). Những câu không trích xuất được nội dung câu hỏi từ DOM sẽ không được lưu vào ngân hàng.

## Khắc phục lỗi kết nối

| Thông báo | Cách xử lý |
| --- | --- |
| `Failed to fetch` / Không kết nối được API | Kiểm tra API URL, mạng/VPN, chứng chỉ HTTPS và quyền truy cập tên miền của extension. Với URL localhost, dịch vụ API tương ứng phải đang chạy. Bản mới không phụ thuộc backend Gemini ở cổng 3030. |
| Chưa có quyền truy cập API URL | Nhấn **Lưu cấu hình** và cho phép Chrome truy cập tên miền API. |
| API key không hợp lệ / 401 / 403 | Dùng key tương ứng nhà cung cấp. Khi lưu, key tự bỏ khoảng trắng, dấu ngoặc kép, tiền tố `Bearer` và ký tự vô hình. Với lỗi 401, thông báo hiển thị endpoint, model và 4 ký tự cuối của key đã gửi để đối chiếu trang quản lý API. |
| Không tìm thấy API hoặc model / 404 | Kiểm tra URL `/v1`, endpoint `/chat/completions` và tên model. |
| Yêu cầu bị từ chối / 400, 422 | Nhà cung cấp từ chối nội dung yêu cầu; thông báo kèm lý do rút gọn, đã che key. Thường do model không thuộc nhóm/kênh mà key được cấp hoặc tên model sai. Nếu lý do nhắc `/v1/responses`, đổi **Kiểu API** sang **Responses**. |
| Hết quota / 429 | Kiểm tra số dư và giới hạn tốc độ của tài khoản API; thử lại sau. |
| API trả HTML hoặc nội dung không phải JSON | URL đang trỏ tới trang web/trang đăng nhập thay vì API Chat Completions. |
| Quá thời gian chờ | Yêu cầu mặc định chờ tối đa 60 giây. Kiểm tra tốc độ mạng/proxy hoặc chọn model phản hồi nhanh hơn. |
| AI trả nhãn đáp án sai / JSON không hợp lệ | Kết quả bị từ chối để tránh điền nhầm. Thử lại câu đó hoặc đổi model tương thích. |
| Không thể đọc trang quiz / Mất kết nối trang | Reload extension tại `chrome://extensions`, tải lại tab Coursera rồi mở lại popup. |

Client không tự thử lại các yêu cầu thất bại để tránh gửi trùng và tốn quota. Lỗi key, quota, URL, mạng và dữ liệu phản hồi được hiển thị riêng.

## Backend tùy chọn

Thư mục `backend` giữ một proxy Node.js cho nhu cầu tích hợp riêng. Popup extension mặc định không đi qua proxy này và không nhận `/api/quiz/analyze` làm API URL Chat Completions.

Dùng Node.js 18 trở lên:

```powershell
cd backend
npm install
# Sao chép .env.example thành .env và điền OPENAI_API_KEY.
npm start
```

Cấu hình backend: `OPENAI_API_KEY`, `OPENAI_BASE_URL`, `OPENAI_MODEL`, `OPENAI_TIMEOUT_MS`, `HOST`, `PORT`. Mặc định bind `127.0.0.1:3030`. `GET /health` kiểm tra backend đang chạy; `POST /api/quiz/analyze` nhận `{ question, options, questionType }`. URL/model upstream chỉ lấy từ môi trường backend. Không commit file `.env`.

## Kiểm thử phát triển

Ở thư mục `coursera-auto-quiz`, cài dev dependencies rồi chạy:

```powershell
npm install
npm test
```

Bộ kiểm thử dùng phản hồi OpenAI giả lập và DOM thử nghiệm; không cần API key, không gọi API thật, không nộp bài. Bao gồm chuẩn hóa URL, xác thực kết quả AI, phân loại lỗi mạng/HTTP/timeout và các luồng quét/điền đáp án.
