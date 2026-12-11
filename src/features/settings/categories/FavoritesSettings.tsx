import { Flag, Trophy } from 'lucide-react';
import { FavoriteClubsEditor } from '../FavoriteClubsEditor';
import { FavoriteF1Editor } from '../FavoriteF1Editor';
import { Panel, PanelHeader } from '../../../kit';

export function FavoritesSettings() {
  return (
    <>
      <Panel className="settings-section">
        <PanelHeader
          title={
            <>
              <Trophy size={16} aria-hidden="true" /> Футбол · клубы и игроки
            </>
          }
        />
        <FavoriteClubsEditor />
      </Panel>
      <Panel className="settings-section">
        <PanelHeader
          title={
            <>
              <Flag size={16} aria-hidden="true" /> Формула 1 · команды и пилоты
            </>
          }
        />
        <FavoriteF1Editor />
      </Panel>
    </>
  );
}
