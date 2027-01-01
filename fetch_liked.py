import sys
import json
import os
from ytmusicapi import YTMusic

def fetch_liked():
    auth_file = None
    if len(sys.argv) > 1 and os.path.exists(sys.argv[1]):
        auth_file = sys.argv[1]
    elif os.path.exists('oauth.json'):
        auth_file = 'oauth.json'
    elif os.path.exists('browser.json'):
        auth_file = 'browser.json'
    
    if not auth_file:
        print(json.dumps({"error": "No authentication found. Please run 'python setup_auth.py' or provide 'browser.json'."}))
        sys.exit(1)

    try:
        ytmusic = YTMusic(auth_file)
        # Fetch the first 200 liked songs and recent history
        liked = ytmusic.get_liked_songs(limit=200)
        history = ytmusic.get_history()
        
        liked_tracks = liked.get('tracks', []) if liked else []
        history_tracks = history if history else []
        
        liked_songs = []
        seen_liked = set()
        for track in liked_tracks:
            video_id = track.get('videoId')
            title = track.get('title')
            if not video_id or video_id in seen_liked:
                continue
            seen_liked.add(video_id)

            artists = track.get('artists') or []
            artist = artists[0].get('name', 'Unknown') if artists else 'Unknown'

            thumbnails = track.get('thumbnails') or []
            thumbnail_url = thumbnails[-1].get('url', '') if thumbnails else ''

            liked_songs.append({
                "id": video_id,
                "title": title,
                "artist": artist,
                "thumbnail": thumbnail_url,
                "source": "liked"
            })
            
        history_songs = []
        seen_history = set()
        for track in history_tracks:
            video_id = track.get('videoId')
            title = track.get('title')
            if not video_id or video_id in seen_history:
                continue
            seen_history.add(video_id)

            artists = track.get('artists') or []
            artist = artists[0].get('name', 'Unknown') if artists else 'Unknown'

            thumbnails = track.get('thumbnails') or []
            thumbnail_url = thumbnails[-1].get('url', '') if thumbnails else ''

            history_songs.append({
                "id": video_id,
                "title": title,
                "artist": artist,
                "thumbnail": thumbnail_url,
                "source": "recent"
            })

        # Combined songs list for backward compatibility
        songs = []
        seen_combined = set()
        for s in liked_songs + history_songs:
            if s["id"] not in seen_combined:
                seen_combined.add(s["id"])
                songs.append({
                    "id": s["id"],
                    "title": s["title"],
                    "artist": s["artist"],
                    "thumbnail": s["thumbnail"]
                })
        
        # Output as JSON so Node can parse it
        print(json.dumps({
            "success": True, 
            "songs": songs, 
            "liked_songs": liked_songs, 
            "history_songs": history_songs, 
            "method": auth_file
        }))
        
    except Exception as e:
        print(json.dumps({"error": str(e)}))
        sys.exit(1)

if __name__ == '__main__':
    fetch_liked()
