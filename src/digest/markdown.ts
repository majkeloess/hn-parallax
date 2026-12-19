import DOMPurify from 'dompurify'
import { marked } from 'marked'

marked.setOptions({ gfm: true, breaks: false })

export function renderMarkdown(markdown: string): string {
	const html = marked.parse(markdown, { async: false })
	if (typeof html !== 'string') {
		throw new Error('Unexpected async markdown render result.')
	}
	return DOMPurify.sanitize(html, {
		USE_PROFILES: { html: true },
		FORBID_TAGS: ['img', 'iframe', 'form', 'input', 'button', 'style', 'video', 'audio'],
		ADD_ATTR: ['target', 'rel'],
	})
}
