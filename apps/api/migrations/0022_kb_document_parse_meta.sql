-- 0022_kb_document_parse_meta: 让详情页「PDF增强解析」「将标题加入索引」两行有真实数据来源。
-- 既有文档不回溯重算（不重排索引），新列只由 worker 在解析/索引时写入。
ALTER TABLE kb_documents
  ADD COLUMN pdf_parse_mode varchar(16) NOT NULL DEFAULT 'text',
  ADD COLUMN title_in_index boolean NOT NULL DEFAULT false;

ALTER TABLE kb_documents
  ADD CONSTRAINT kb_documents_pdf_parse_mode_check
    CHECK (pdf_parse_mode IN ('text', 'vlm'));
