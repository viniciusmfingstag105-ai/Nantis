# Runbook: incidente de segurança ou de dados

Use este runbook quando houver suspeita de acesso indevido, vazamento, segredo exposto ou
dados de uma empresa visíveis para outra.

## 1. Conter (primeiros 30 minutos)

- [ ] Revogar chaves e tokens envolvidos (APIs de IA, Meta, Supabase, Asaas) e gerar novos no cofre
- [ ] Encerrar sessões suspeitas e, se preciso, bloquear o acesso da empresa ou do usuário
- [ ] Pausar a skill, integração ou rota envolvida
- [ ] Preservar evidências: logs, traces e registros de auditoria (não apagar nada)

## 2. Avaliar

- [ ] Quais empresas foram afetadas
- [ ] Quais dados (pessoais? de saúde?) e quantos titulares
- [ ] Desde quando, e se o acesso ainda está aberto

## 3. Comunicar

- [ ] Avisar as clínicas afetadas em até 24 horas após confirmar o incidente, com o que se sabe até o momento
- [ ] Apoiar a clínica (controladora) na comunicação à ANPD e aos titulares, que deve ocorrer em até
      3 dias úteis quando houver risco ou dano relevante (Resolução CD/ANPD nº 15/2024)

## 4. Corrigir

- [ ] Eliminar a causa
- [ ] Restaurar do backup, se necessário
- [ ] Adicionar teste que reproduz o problema

## 5. Aprender

- [ ] Relatório sem culpados: causa, impacto, linha do tempo, ações e prazos
- [ ] Registrar o incidente (mesmo se não precisar ser comunicado) e guardar por no mínimo 5 anos
