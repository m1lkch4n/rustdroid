import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/space-grotesk';
import '@fontsource-variable/jetbrains-mono';
import '../styles.css';
import TrendsScreen from './TrendsScreen.jsx';

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <TrendsScreen />
  </StrictMode>,
);
