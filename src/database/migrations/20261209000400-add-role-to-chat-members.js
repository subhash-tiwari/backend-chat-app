'use strict';

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      await queryInterface.addColumn(
        'chat_members',
        'role',
        {
          type: Sequelize.ENUM('admin', 'member'),
          allowNull: false,
          defaultValue: 'member',
        },
        { transaction },
      );

      await queryInterface.addIndex('chat_members', ['chat_id', 'role'], {
        name: 'chat_members_chat_id_role_idx',
        transaction,
      });
    });
  },

  async down(queryInterface) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      await queryInterface.removeIndex(
        'chat_members',
        'chat_members_chat_id_role_idx',
        { transaction },
      );
      await queryInterface.removeColumn('chat_members', 'role', {
        transaction,
      });
      await queryInterface.sequelize.query(
        'DROP TYPE IF EXISTS "enum_chat_members_role";',
        { transaction },
      );
    });
  },
};

