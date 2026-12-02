alter table public.cleaning_checklists add column if not exists deposit_video_path text;
update storage.buckets set file_size_limit = 10485760, allowed_mime_types = array['image/jpeg','image/png','image/webp','video/mp4','video/quicktime']::text[] where id='cleaning-reports' and public=false;
