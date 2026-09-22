# Coursera Auto Quiz - Chrome Extension

Extension hỗ trợ đọc, phân tích và hiển thị gợi ý học tập cho câu hỏi trắc nghiệm Coursera thông qua Gemini AI API. Tiện ích không tự chọn đáp án hoặc nộp bài thay người học.

## Hướng dẫn cài đặt vào Chrome

### Bước 1: Chuẩn bị thư mục Extension
1. Tải bộ mã nguồn từ studio này (nhấn nút **"Tải trọn bộ Extension (ZIP)"**).
2. Giải nén file zip vào một thư mục trên máy tính của bạn (ví dụ: `C:\coursera-auto-quiz` hoặc `~/coursera-auto-quiz`).

### Bước 2: Bật Developer Mode trong Chrome
1. Mở trình duyệt Google Chrome.
2. Truy cập thanh địa chỉ: `chrome://extensions`
3. Ở góc trên bên phải, gạt bật công tắc **Developer mode** (Chế độ dành cho nhà phát triển).

### Bước 3: Load Extension
1. Nhấn nút **"Load unpacked"** (Tải tiện ích đã giải nén).
2. Chọn thư mục mà bạn vừa giải nén ở Bước 1.
3. Extension **Coursera Auto Quiz - Gemini AI Assistant** sẽ xuất hiện trên danh sách!

### Bước 4: Khởi chạy Backend bảo vệ API Key
1. Chuyển vào thư mục `backend`.
2. Chạy lệnh:
   ```bash
   npm install
   npm start
   ```
3. Giữ cửa sổ lệnh đang chạy. Extension sẽ kết nối tới `http://localhost:3030`.

Sau khi load extension, dán Gemini API key từ Google AI Studio vào ô **Gemini API key** trong popup và nhấn **Lưu**. Key được lưu trong Chrome extension và chỉ chuyển tới backend trên `localhost`; không cần tạo file `.env` khi dùng cách này.

Nếu popup hiển thị “Không thể lấy gợi ý”, hãy kiểm tra cửa sổ backend: lỗi API key hoặc model sẽ được in tại đó.
