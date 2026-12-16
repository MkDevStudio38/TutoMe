import type { RecordedAction } from './types';

// Génération du texte des étapes par modèles de phrases (gratuit, hors ligne, instantané).
// Une IA locale (Gemini Nano, Ollama) pourra reformuler ces phrases dans une étape ultérieure.

const q = (s: string) => `« ${s} »`;

function shorten(s: string, max = 80): string {
  const clean = s.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

export function describeAction(a: RecordedAction): string {
  const label = a.target?.label ? shorten(a.target.label) : '';
  const role = a.target?.role ?? 'generic';

  switch (a.kind) {
    case 'navigate': {
      const title = shorten(a.pageTitle || hostOf(a.url), 70);
      return `Accédez à ${q(title)} (${hostOf(a.url)}).`;
    }
    case 'type': {
      const field = label ? ` dans le champ ${q(label)}` : '';
      let text: string;
      if (a.valueMasked) {
        text = `Saisissez ${maskedNoun(a)}${field}`;
      } else if (a.value) {
        text = `Saisissez ${q(shorten(a.value, 60))}${field}`;
      } else {
        text = `Videz le champ${label ? ` ${q(label)}` : ''}`;
      }
      return a.key === 'Enter' ? `${text}, puis appuyez sur Entrée.` : `${text}.`;
    }
    case 'select': {
      const value = a.value ? q(shorten(a.value, 60)) : 'une option';
      return label ? `Sélectionnez ${value} dans la liste ${q(label)}.` : `Sélectionnez ${value}.`;
    }
    case 'key':
      return `Appuyez sur ${keyName(a.key)}.`;
    case 'switch-tab': {
      const title = shorten(a.pageTitle || hostOf(a.url), 70);
      return `Passez à l'onglet ${q(title)}.`;
    }
    case 'manual':
      return '';
    case 'click':
    default:
      return describeClick(role, label, a.target?.checked);
  }
}

function describeClick(role: string, label: string, checked?: boolean): string {
  if (!label) {
    switch (role) {
      case 'textbox':
        return 'Cliquez dans le champ de saisie.';
      case 'image':
        return "Cliquez sur l'image.";
      case 'link':
        return 'Cliquez sur le lien.';
      default:
        return 'Cliquez ici.';
    }
  }
  switch (role) {
    case 'link':
      return `Cliquez sur le lien ${q(label)}.`;
    case 'checkbox':
      return checked === false ? `Décochez ${q(label)}.` : `Cochez ${q(label)}.`;
    case 'radio':
    case 'option':
      return `Sélectionnez ${q(label)}.`;
    case 'textbox':
      return `Cliquez dans le champ ${q(label)}.`;
    case 'select':
      return `Ouvrez la liste ${q(label)}.`;
    case 'tab':
      return `Ouvrez l'onglet ${q(label)}.`;
    case 'menuitem':
      return `Choisissez ${q(label)} dans le menu.`;
    case 'image':
      return `Cliquez sur l'image ${q(label)}.`;
    default:
      return `Cliquez sur ${q(label)}.`;
  }
}

function maskedNoun(a: RecordedAction): string {
  const l = (a.target?.label ?? '').toLowerCase();
  if (/mot de passe|password|passe/.test(l)) return 'votre mot de passe';
  if (/mail/.test(l)) return 'votre adresse e-mail';
  if (/carte|card|cb/.test(l)) return 'votre numéro de carte';
  if (/t[ée]l|phone/.test(l)) return 'votre numéro de téléphone';
  return 'la valeur voulue';
}

function keyName(key?: string): string {
  switch (key) {
    case 'Enter':
      return 'Entrée';
    case 'Escape':
      return 'Échap';
    case 'Tab':
      return 'Tab';
    default:
      return key ? q(key) : 'une touche';
  }
}
