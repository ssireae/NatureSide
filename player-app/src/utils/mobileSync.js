import { Filesystem } from '@capacitor/filesystem';
import { Capacitor } from '@capacitor/core';

const MUSIC_DIR = 'file:///sdcard/Music/YTMusic';

export const getLocalSongs = async () => {
    try {
        const result = await Filesystem.readdir({
            path: MUSIC_DIR,
        });
        
        // On Android, Filesystem.readdir returns objects with 'name' and 'uri'
        const files = result.files;
        
        const songs = files.filter(f => f.name.endsWith('.mp3')).map(async (f) => {
            const base = f.name.replace('.mp3', '');
            const thumbFile = `${base}.jpg`;
            const hasThumb = files.some(file => file.name === thumbFile);
            
            let albumArt = null;
            if (hasThumb) {
                try {
                    const thumbUri = f.uri.replace(f.name, thumbFile);
                    const fileData = await Filesystem.readFile({
                        path: thumbUri
                    });
                    albumArt = `data:image/jpeg;base64,${fileData.data}`;
                } catch(e) {
                    console.error("Failed to read thumb", e);
                }
            }
            
            return {
                title: base,
                artist: 'Offline',
                fileUrl: Capacitor.convertFileSrc(f.uri),
                albumArt,
                fileName: f.name,
                isLocal: true
            };
        });
        
        const results = await Promise.all(songs);
        return results.sort((a, b) => a.title.localeCompare(b.title));
    } catch(e) {
        console.error('Failed to read native storage:', e);
        return [];
    }
}

