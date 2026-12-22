import { useMemo } from 'react'
import { renderMarkdown } from '../../lib/markdown'
import { cn } from '../../lib/cn'
import styles from './markdown_content.module.css'

export function MarkdownContent({ content, className }: { content: string; className?: string }) {
  const html = useMemo(() => renderMarkdown(content), [content])
  return (
    <div
      className={cn(styles.markdown, className)}
      data-testid="assistant-markdown"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  )
}
