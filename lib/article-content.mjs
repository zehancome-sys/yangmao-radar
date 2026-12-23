import {createHash} from 'node:crypto';

// Keep the fingerprint compatible with existing extraction caches.
export const contentOf = record => ((record.feedContentComplete&&record.feedText)||record.body||record.feedText||record.snippet||'').slice(0,20000);
export const contentKey = record => createHash('sha256').update(JSON.stringify([record.title,contentOf(record),record.publishedAt])).digest('hex');
export const extractionStatus = record => record.extraction?.status==='complete'&&record.extraction.fingerprint===contentKey(record)?'complete':record.extraction?.status==='error'?'error':'pending';
