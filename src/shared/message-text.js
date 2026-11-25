export const contentText = content => (content ?? []).filter(block => block?.type === 'text').map(block => block.text).join('\n')
// A name can contain brackets. Generated headers end at the newline; without a
// newline, a legacy inline header still stops at its first closing bracket.
export const HEADER = /^\[(Message from|Reply from|Group chat|Group post from|Bot team setup|Handoff · part|Secret card)(?:[^\r\n]*\]\r?\n|[^\]\r\n]*\])/
export const stripHeader = text => text.replace(HEADER, '')
